# RevertDB — Architecture & Decisions

This document records the technical analysis and architectural decisions behind RevertDB.
It is updated as each phase lands.

## 1. Problem statement

Relational databases commit transactions durably: once `COMMIT` returns, the data is final.
There is no built-in "Ctrl + Z". RevertDB adds:

1. **Capture** of every `INSERT` / `UPDATE` / `DELETE` (state before + after, as JSON).
2. **Persistent history** that is queryable (table, record, period, user, ChangeSet).
3. **Undo** via compensating operations, guarded by conflict detection.

## 2. Capture strategy — why triggers (ADR-001)

| Option                            | Transactional?         | Real-time? | Works on managed DBs?    | Verdict                                                                  |
| --------------------------------- | ---------------------- | ---------- | ------------------------ | ------------------------------------------------------------------------ |
| Application-layer logging         | ❌ (can forget / race) | ✅         | ✅                       | Rejected: not atomic with DML                                            |
| Binary log / CDC (binlog readers) | ✅                     | ⚠️ async   | ❌ (needs binlog access) | Rejected for MVP: external process, polling-like consumer, no PK context |
| **MySQL triggers**                | **✅**                 | **✅**     | **✅**                   | **Chosen**                                                               |

**Key property:** MySQL triggers execute synchronously inside the triggering statement, and
trigger-generated statements participate in the _same transaction_. Therefore:

- If the application issues `ROLLBACK`, the history rows written by triggers roll back too —
  satisfying the "history must respect transactions" requirement **without polling**.
- If the application commits, the history row commits atomically with the data change.

### Trigger design (Phase 2)

- One `AFTER INSERT`, one `AFTER UPDATE`, one `AFTER DELETE` trigger per tracked table.
- Triggers insert into a central history table (e.g. `revertdb.changes`), **never** into the
  tracked table itself (MySQL forbids a trigger from modifying the table that fired it anyway).
- `NEW`/`OLD` row images are serialized with `JSON_OBJECT(...)` / `JSON_ARRAYAGG(...)` over the
  table's column list, produced from `information_schema` at install time.
- Operation id: `UUID()` generated inside the trigger.
- User context: `CURRENT_USER()` + `CONNECTION_ID()`, plus optional application-supplied
  session variables (`@revertdb_user`) set by the driver before DML.

### Known MySQL trigger limitations (documented, not hidden)

1. **No dynamic SQL in triggers** — `PREPARE`/`EXECUTE` are not allowed in stored programs.
   Consequence: the trigger body must be generated as static SQL per table (we generate and
   escape it at `track()` time from validated metadata).
2. **JSON serialization of exotic types** — `BLOB`/`GEOMETRY` are not directly JSON-safe;
   the generator stores base64/hex markers for binary columns (Phase 2 detail).
3. **Trigger count** — practical limit is high (hundreds per table) but non-zero; we create
   exactly 3 per tracked table and reuse them for all operations.
4. **`AUTO_INCREMENT`** — undoing an `INSERT` does not restore the counter (documented;
   counters are monotonic by design in InnoDB).
5. **Existing triggers** — `track()` must inspect `information_schema.triggers` and refuse
   (or compose carefully) when naming collisions exist; RevertDB uses a reserved
   `revertdb_` naming prefix.
6. **Cascaded FK actions do not fire triggers** — MySQL documents that "by default,
   cascaded foreign key actions do not activate triggers" (`enable_cascade_triggers`
   exists only since 9.7, session-scoped, and has no effect with InnoDB-native FK
   handling). Consequence: child rows removed/updated by `ON DELETE CASCADE` /
   `ON UPDATE CASCADE` are **not captured**, so undoing the parent change does not
   restore them. RevertDB documents this gap instead of hiding it; applications that
   need complete history should use `RESTRICT`/`NO ACTION` and delete children
   explicitly (e.g. inside `runChangeSet`).

## 3. History storage (ADR-002)

- Central append-only table(s) in a dedicated schema (`revertdb`), not per-table shadow copies.
- States stored as `JSON` columns (`previous_state`, `new_state`).
- "Protected against silent mutation": the library never issues `UPDATE`/`DELETE` on history
  rows except the single `reverted_at` marker; MySQL has no true append-only constraint, so
  Phase 2 also documents a least-privilege grant strategy (app user: `INSERT, SELECT` only on
  `revertdb.*`; maintenance user: full).
- Retention/cleanup: scheduled `DELETE` of rows older than a configured horizon (Phase 5).

## 4. SQL identifier safety (ADR-003)

Dynamic SQL (generated trigger bodies, history queries with table filters) is the
injection surface. Policy:

- Identifiers must match `^[A-Za-z_$][A-Za-z0-9_$]*$` and ≤ 64 chars — **allowlist, not
  escaping**. Invalid names throw `ValidationError` before any SQL is built.
- The `revertdb` _schema_ is reserved: `track()` rejects tables inside it
  (protects the bookkeeping store without over-restricting user names such as
  a database legitimately called `revertdb_test`).
- Values always use server-side prepared statements (`execute`) with `?` placeholders.
- Multiple statements are disabled in the pool (`multipleStatements: false`).
- DDL (CREATE TRIGGER etc.) runs through the text protocol with SQL assembled
  exclusively from previously validated identifiers and literals.

## 5. Concurrency & undo safety (ADR-004)

Undo runs inside a transaction and re-reads the current row before compensating:

- **Undo INSERT** → current row must equal `new_state` (no later changes) before `DELETE`.
- **Undo UPDATE** → current row must equal the change's `new_state` before restoring
  `previous_state` (the "User A vs User B" scenario raises `ConflictError` instead of
  silently overwriting B).
- **Undo DELETE** → target PK must not exist before re-`INSERT`.
- Conflicts are detected with `SELECT ... FOR UPDATE` (row locks) so two concurrent undos
  serialize; deadlock (`errno 1213`) and lock-wait timeout (`errno 1205`) are retried up to
  3 times with a small backoff.

Implemented transaction protocol (`UndoExecutor`):

1. Clear `@revertdb_user` / `@revertdb_changeset_id` so compensation rows are not
   attributed to a stale session context.
2. `SELECT reverted_at_us FROM revertdb.changes WHERE id = ? FOR UPDATE` — locks the
   history row and re-checks `ALREADY_REVERTED` against concurrent undos.
3. `SELECT JSON_OBJECT(<state expressions>) ... FOR UPDATE` — locks and reads the current
   row using **the exact expressions the capture trigger used** (ADR-006), so the JS
   comparison is canonical by construction (no Date/Buffer/precision normalization).
   Missing table → `TABLE_MISSING` (errno 1146); missing registry entry →
   `UNTRACKED_TABLE`.
4. `ConflictDetector` (pure) → `ConflictError` on `abort` (default). `strategy: 'force'`
   is explicit and only overrides `ROW_MISSING` / `ROW_EXISTS` / `STATE_DIVERGED`
   (`ALREADY_REVERTED`, `UNTRACKED_TABLE`, `TABLE_MISSING` always throw).
5. Compensating DML: `INSERT`→`DELETE`, `UPDATE`→`UPDATE` restoring `previous_state`
   (generated columns skipped, PK columns restored when the key itself changed),
   `DELETE`→`INSERT` (or a converging `UPDATE` under `force`).
6. Mark the compensation change written by the trigger **in this same transaction**
   (identified by `schema + table + connection_id = CONNECTION_ID() + changed_at_us >=
tx marker`) as reverted, then mark the original change — so `activeOnly` history and
   `undoLast()` only ever see user-initiated changes.

`preview()` performs the same analysis without a transaction and without locks
(read-only snapshot).

## 5b. Timestamps (ADR-005)

History rows carry two time representations:

- **`changed_at_us BIGINT`** — epoch **microseconds**, authoritative for ordering,
  period filters and undo bookkeeping. Computed as
  `ROUND(UNIX_TIMESTAMP(NOW(6)) * 1000000)`. `NOW(6)` is session-local and
  `UNIX_TIMESTAMP` interprets its argument in the session zone, so the epoch is
  exact regardless of the server/collector time zone (using `UTC_TIMESTAMP(6)`
  here would shift by the session offset — verified empirically).
- **`changed_at DATETIME(6)`** — UTC wall clock (`UTC_TIMESTAMP(6)`) for human
  reporting. Display-only.

JS `Date` values are converted with `dateToMicros`/`microsToDate`
(`src/utils/time.ts`), never through server session time zones.

## 5c. State encodings (ADR-006)

Row images are JSON built by the triggers. Binary columns → `TO_BASE64`, `BIT`
→ `BIN` (readable 0/1 text), `DECIMAL` → `CAST(... AS CHAR)` (MySQL JSON would
otherwise coerce to double and lose precision; this also matches how mysql2
reads DECIMAL back, so undo comparisons agree). Full table in
[tracking.md](tracking.md).

## 5d. Change sets & FK ordering (ADR-007)

`runChangeSet(label, fn)` runs `fn(tx)` inside one transaction with
`@revertdb_changeset_id` bound to a fresh UUID, so every trigger-captured
change joins the set. The change ids (capture order, paginated at 1000) and
the `revertdb.changesets` row are written **inside the same transaction**
(atomic with the DML), and the session variable is cleared in `finally` —
session variables are _not_ transactional, so a pooled connection must never
return with a stale tag. DML issued on the pool instead of `tx` cannot join
the set (documented limitation).

`undoChangeSet(id)` reverts the whole set in **one transaction**
(all-or-nothing):

1. load all changes newest-first (repository order = base undo order);
2. changes already reverted are skipped — `UndoExecutor.executeBatch(...,
mode: 'skip')` re-checks `reverted_at_us` under the history-row lock, so
   a concurrent individual `undo()` cannot break the batch; a partially
   applied set is resumable. No active change → `UndoNotFoundError`;
3. any active change whose table lost its registry entry →
   `ConflictError(UNTRACKED_TABLE)` _before_ anything executes;
4. order the batch with FK constraints (below), then compensate every entry
   with the ADR-004 protocol; any conflict rolls the entire batch back;
5. return one `UndoPreview` per change of the set, newest first.

### FK ordering

Reverse chronological order is correct whenever `changed_at_us` values are
distinct — but `NOW(6)` is **statement-scoped**: rows changed by a single
statement share the timestamp (e.g. a multi-row self-FK `INSERT`), and the
id tie-break (MySQL `UUID()` is v1 ≈ insertion order) can put a parent before
its child, so undo would delete the parent first and violate the FK.

`MySQLForeignKeyInspector` reads `information_schema.KEY_COLUMN_USAGE` (a
row-constructor `IN` over the set's `(schema, table)` pairs, grouped per
constraint so composite FKs keep aligned column lists) and
`orderChangesForUndo` runs Kahn's algorithm over the base order:

- both compensations `DELETE` (undoing INSERTs) → the child row is deleted
  before the parent row;
- both compensations `INSERT` (undoing DELETEs) → the parent row is restored
  before the child row;
- `UPDATE` compensations and mixed pairs impose no constraint.

Edges are **row-level**: a pair is constrained only when the child's FK value
(in the state the compensation acts on — `new_state` for deletes,
`previous_state` for restores) actually references the parent's key. That is
required for self-references: table-level edges would add both directions
between any two rows of the same table and always cycle. Genuine cycles
(mutual FKs) fall back to base order.

### Capture gap: cascaded actions

Because cascaded FK actions do not fire triggers (see §2.6), child rows
changed by `ON DELETE CASCADE` / `ON UPDATE CASCADE` are not captured and
cannot be undone. Multi-table `DELETE` also fails immediate FK checks when a
parent row is still referenced, so equal-timestamp cross-table deletions
cannot occur naturally — the equal-timestamp case that matters is the
single-statement (usually self-FK) one above.

## 6. Module layout

```
core/        orchestrators (RevertDB façade, ChangeManager)
contracts/   interfaces (DatabaseDriver, HistoryRepository, ChangeTracker)
drivers/     engine-specific implementations (MySQL: driver, inspector, FK inspector, triggers)
tracking/    capture install + record normalization
history/     persistence + queries
undo/        compensating operations, conflict detection, preview, change sets, FK ordering
models/      shared types (Change, ChangeSet, FkRelation)
exceptions/  typed error hierarchy (RevertDBError base)
utils/       identifier validation, JSON state serialization
```

Dependencies point inward: `drivers` → `contracts` ← `core`; `core` never imports a concrete
driver except at the composition root (`RevertDB` constructor selects the driver by name).

## 7. Phase roadmap & current status

- **Phase 1 — Foundation ✅**: toolchain (TS strict, ESLint, Prettier, tsup, Vitest),
  contracts, models, exceptions, identifier validation, `MySQLDriver` (pool +
  text/execute protocols + transactions), `RevertDB` façade with `connect`/`disconnect`.
- **Phase 2 — Change Tracking ✅**: `MySQLInspector`, `MySQLTriggerManager`,
  `ChangeCapture` (pure trigger SQL builder), `ChangeRecorder` (history DDL +
  registry), `ChangeManager`, `MySQLHistoryRepository`, `HistoryManager`,
  `RevertDB.track/untrack/listTracked/isTracking/history/getChange`.
  Covers: INSERT/UPDATE/DELETE capture, noise guard for no-op updates,
  transactional history (ROLLBACK erases it), composite PKs, BLOB/DECIMAL/BIT/JSON
  encodings, app-supplied `@revertdb_user`, history queries (table, record, period,
  user, operation id, changeset, activeOnly, limit/offset), ChangeSet persistence,
  `markReverted`.
- **Phase 3 — Undo engine ✅**: `ConflictDetector` (pure conflict analysis:
  `ALREADY_REVERTED`, `ROW_MISSING`, `ROW_EXISTS`, `STATE_DIVERGED`, `UNTRACKED_TABLE`,
  `TABLE_MISSING`), `statements` (canonical row read + compensating SQL + per-encoding
  parameter binding), `UndoExecutor` (lock/recheck/compensate/mark in one transaction
  with bounded deadlock retry), `UndoManager` (`preview()`/`undo()`/`undoLast()`),
  `ConflictError`/`UndoNotFoundError`, `RevertDB.preview/undo/undoLast`.
  Covers: undo of INSERT/UPDATE/DELETE, A→B→C scene (divergence refused, chain unwinds),
  `force` strategy, ALREADY_REVERTED, ROW_MISSING/ROW_EXISTS, composite PKs,
  PK-changing UPDATEs, generated columns, BIT/BLOB/DECIMAL/JSON round-trips,
  UNTRACKED_TABLE/TABLE_MISSING, `undoLast`, compensation changes sealed as reverted.
- **Phase 4 — ChangeSets ✅**: `ChangeSetManager` (`runChangeSet` groups captured
  changes into one revertible unit inside a single transaction; `undoChangeSet`
  reverts the whole set atomically, skipping already-reverted changes so a partial
  undo can resume), `UndoExecutor.executeBatch` (all entries in one transaction,
  `mode: 'throw' | 'skip'`), `MySQLForeignKeyInspector` +
  `orderChangesForUndo` (Kahn ordering with row-level FK edges, cycle fallback),
  shared `preview` helpers, `RevertDB.runChangeSet/undoChangeSet`.
  Covers: grouping + capture order, rollback on callback error (DML, captured
  changes and the change set all vanish, session tag cleared), atomic set undo,
  mid-set conflict rolling back everything, resume after a partial undo,
  UNTRACKED_TABLE aborting the set, unknown/empty/fully-reverted sets,
  equal-timestamp self-FK insert undone children-first, cross-table
  parent/child set.
- **Phase 5 — DX ✅**: public GitHub repo (`WellyngtomBarcellos/revertdb`) with
  GitHub Actions CI (Node 20/22/24 matrix, MySQL 8.4 container, full gate:
  typecheck → lint → format → test → build), `docs/api.md` (complete public API
  reference), `CHANGELOG.md`, runnable `examples/` (basic walkthrough +
  conflict/force demo) and npm packaging readiness (`repository`/`keywords`,
  `verify` + `prepublishOnly` gates, `npm pack` validated). Publishing to npm
  (`npm login` + `npm publish`) is intentionally deferred — no tokens in CI.

## 8. Testing strategy

- **Unit tests** (no DB): validation, config normalization, error mapping,
  column encodings, trigger SQL generation, history query/PK resolution,
  conflict detection, compensating SQL/parameter building, undo orchestration
  and change-set orchestration (fake drivers), FK undo ordering (pure).
- **Integration tests** (real MySQL 8.4 via `scripts/docker-compose.test.yml`):
  connection lifecycle, parameterized queries, commit/rollback semantics,
  isolation visibility, trigger install/capture/untrack, transactional history,
  history queries and ChangeSets, preview/undo/undoLast with conflict scenarios,
  change-set grouping/atomic undo/FK ordering.
  Suites self-skip when the DB is unreachable
  (`tests/helpers/testDatabase.ts`); test files run sequentially
  (`fileParallelism: false`) because they share one MySQL instance.
- Current total: **243 passing** (11 unit files + 5 integration files).
