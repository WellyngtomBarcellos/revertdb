# API Reference

Public surface exported from `revertdb` (v0.1.0). Everything documented here
exists in the code — see [architecture.md](architecture.md) for design decisions
and [tracking.md](tracking.md) for the capture mechanism.

## Table of contents

- [RevertDB](#revertdb) — lifecycle, tracking, history, undo, change sets
- [Configuration](#configuration)
- [Types](#types)
- [Exceptions](#exceptions)
- [Advanced exports](#advanced-exports)

---

## RevertDB

```ts
import { RevertDB } from 'revertdb';

const revert = new RevertDB({ driver: 'mysql', connection: {/* ... */} });
```

### Lifecycle

| Method                   | Returns                  | Description                                                        |
| ------------------------ | ------------------------ | ------------------------------------------------------------------ |
| `connect()`              | `Promise<void>`          | Opens the connection pool and verifies it with a ping. Idempotent. |
| `disconnect()`           | `Promise<void>`          | Closes the pool. Safe to call multiple times.                      |
| `isConnected()`          | `boolean`                | Whether RevertDB currently holds an open connection.               |
| `getDriver()`            | `DatabaseDriver`         | Escape hatch: the underlying driver (advanced use).                |
| `getHistoryRepository()` | `MySQLHistoryRepository` | Repository access for programmatic history persistence.            |

### Tracking

| Method                         | Returns                      | Description                                                                                                         |
| ------------------------------ | ---------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `track(options: TrackOptions)` | `Promise<void>`              | Installs `INSERT`/`UPDATE`/`DELETE` triggers on the given tables. Idempotent (re-refreshes already-tracked tables). |
| `untrack(tables, schema?)`     | `Promise<void>`              | Removes the triggers. Captured history is preserved.                                                                |
| `listTracked()`                | `Promise<TrackedTableRef[]>` | Tables currently being tracked.                                                                                     |
| `isTracking(table, schema?)`   | `Promise<boolean>`           | Whether one table is tracked.                                                                                       |

```ts
await revert.track({ tables: ['users', 'posts'] }); // bare names → connection database
await revert.track({ tables: ['app.users'], schema: 'app' }); // or qualified
```

### History

| Method                          | Returns                   | Description                                            |
| ------------------------------- | ------------------------- | ------------------------------------------------------ |
| `history(query?: HistoryQuery)` | `Promise<Change[]>`       | Change history, **newest first**, default `limit` 100. |
| `getChange(id)`                 | `Promise<Change \| null>` | One change by id, or `null`.                           |

```ts
await revert.history({
  table: 'users', // bare or 'schema.table'
  recordId: 10, // number | string | { col: value, ... } for composite PKs
  from: new Date('2026-01-01'),
  to: new Date('2026-02-01'),
  userId: 'alice@%', // LIKE pattern
  changesetId: cs.id,
  activeOnly: true, // only not-yet-reverted changes
  limit: 50,
  offset: 0,
});
```

All filters are optional and combined with `AND`.

### Undo (single change)

| Method               | Returns                | Description                                                                            |
| -------------------- | ---------------------- | -------------------------------------------------------------------------------------- |
| `preview(id)`        | `Promise<UndoPreview>` | Read-only analysis: what `undo()` would do, current/projected states, conflict.        |
| `undo(id, options?)` | `Promise<UndoPreview>` | Reverts one change atomically (compensation + history bookkeeping in one transaction). |
| `undoLast(options?)` | `Promise<UndoPreview>` | Reverts the most recent change that is still active.                                   |

```ts
import { ConflictError } from 'revertdb';

try {
  await revert.undo(change.id);
} catch (error) {
  if (error instanceof ConflictError) {
    error.conflict.reason; // ConflictReason (see below)
    error.conflict.changedColumns; // diverged columns (STATE_DIVERGED)
  }
}

// Opt-in override — never applied by default:
await revert.undo(change.id, { strategy: 'force' });
```

Compensation mapping: `INSERT → DELETE`, `UPDATE → UPDATE (restore previous
state)`, `DELETE → INSERT (re-insert captured row)`.

### ChangeSets (grouped undo)

| Method                        | Returns                      | Description                                                            |
| ----------------------------- | ---------------------------- | ---------------------------------------------------------------------- |
| `runChangeSet(label, fn)`     | `Promise<ChangeSet>`         | Runs `fn(tx)` in one transaction; every captured change joins the set. |
| `undoChangeSet(id, options?)` | `Promise<UndoPreview[]>`     | Reverts the whole set in one transaction, FK-ordered, newest first.    |
| `saveChangeSet(changeSet)`    | `Promise<void>`              | Persists a change set manually.                                        |
| `findChangeSet(id)`           | `Promise<ChangeSet \| null>` | Looks up a change set.                                                 |

```ts
const changeSet = await revert.runChangeSet('checkout', async (tx) => {
  await tx.execute('UPDATE users SET balance = balance - ? WHERE id = ?', [10, 10]);
  await tx.execute('INSERT INTO orders (id, user_id) VALUES (?, ?)', [99, 10]);
});

const previews = await revert.undoChangeSet(changeSet.id);
```

Semantics:

- **All DML must use the provided `tx`** — that is what makes data, captured
  changes and the change set itself commit/roll back as one unit.
- `undoChangeSet` is **all-or-nothing**: a conflict anywhere rolls the entire
  batch back and throws `ConflictError`.
- Changes **already reverted are skipped**, so a partially applied set can be
  resumed by calling it again.
- Compensations run in an order that keeps foreign keys valid after each
  statement (including self-references with equal timestamps); rows restored
  come back before their children, deleted children go before their parents.
- Unknown id or no active changes left → `UndoNotFoundError`.
- A change whose table lost tracking → `ConflictError('UNTRACKED_TABLE')`,
  thrown **before** anything executes.

---

## Configuration

```ts
import type { RevertDBConfig, MySQLConnectionOptions } from 'revertdb';

interface RevertDBConfig {
  driver: 'mysql';
  connection: MySQLConnectionOptions;
}

interface MySQLConnectionOptions {
  host: string;
  port?: number; // default 3306
  user: string;
  password?: string; // default ''
  database: string; // default schema for bare table names
  connectionLimit?: number; // pool size, default 10
  connectTimeoutMs?: number; // default 10_000
  allowPublicKeyRetrieval?: boolean; // default true (see below)
}
```

Invalid configuration throws `ConfigurationError` (`E_CONFIG`) at construction.

### `allowPublicKeyRetrieval`

MySQL 8's default auth plugin, `caching_sha2_password`, needs the server's
RSA public key for full authentication over plain TCP (first connection after
a server restart, cold auth cache). The driver defaults this to `true` so
connections work out of the box; set `false` to require TLS (`ssl`) or a
pinned `serverPublicKey` instead — recommended on untrusted networks, where a
MITM could otherwise substitute the key and recover the password.

### Required privileges

See the [README](../README.md#required-mysql-privileges) for the full table.
In short: global `CREATE` (history schema), `SELECT/INSERT/UPDATE/DELETE` on
`revertdb.*`, and `TRIGGER` + normal DML on the tracked schema. With binary
logging enabled (MySQL 8 default), trigger creation without `SUPER` also
requires the server setting `log_bin_trust_function_creators = 1`
(`SET PERSIST log_bin_trust_function_creators = 1;`), otherwise `track()`
fails with errno 1419.

---

## Types

### `Change`

```ts
interface Change {
  id: string; // MySQL UUID() (RFC 4122 v1)
  changesetId: string | null;
  schema: string;
  table: string;
  primaryKey: PrimaryKey;
  operation: 'INSERT' | 'UPDATE' | 'DELETE';
  previousState: RowImage | null; // null for INSERT
  newState: RowImage | null; // null for DELETE
  timestamp: Date; // UTC, statement-scoped precision
  userId: string | null; // MySQL user or @revertdb_user
  connectionId: number | null;
  revertedAt: Date | null; // null = still active
}
```

### `ChangeSet`

```ts
interface ChangeSet {
  id: string;
  label: string | null;
  createdAt: Date;
  changeIds: string[]; // capture order
}
```

### `HistoryQuery`

```ts
interface HistoryQuery {
  id?: string;
  table?: string; // bare or 'schema.table'
  recordId?: PrimaryKey; // number | string | { column: value, ... }
  from?: Date; // inclusive
  to?: Date; // inclusive
  userId?: string;
  changesetId?: string;
  activeOnly?: boolean;
  limit?: number; // default 100
  offset?: number;
}
```

### `UndoPreview`

```ts
interface UndoPreview {
  change: Change;
  compensatingAction: 'INSERT' | 'UPDATE' | 'DELETE';
  canUndo: boolean;
  conflict: UndoConflict | null;
  currentState: RowImage | null; // null if row/table missing or untracked
  stateAfterUndo: RowImage | null; // null when the compensation deletes the row
}
```

### `UndoConflict` / `ConflictReason`

```ts
interface UndoConflict {
  reason: ConflictReason;
  message: string;
  changedColumns: string[]; // STATE_DIVERGED only, [] otherwise
}

type ConflictReason =
  | 'ALREADY_REVERTED' // change was undone by a previous undo()
  | 'TABLE_MISSING' // table dropped after capture
  | 'UNTRACKED_TABLE' // tracking removed; registry metadata unavailable
  | 'ROW_MISSING' // row is gone (blocking undo of INSERT/UPDATE)
  | 'ROW_EXISTS' // row exists again (blocking undo of DELETE)
  | 'STATE_DIVERGED'; // row modified after the captured operation
```

### `UndoOptions`

```ts
type UndoStrategy = 'abort' | 'force'; // default 'abort'
interface UndoOptions {
  strategy?: UndoStrategy;
}
```

`'force'` applies the compensating action regardless of divergence — it is
**never** used implicitly.

### Other

| Type                       | Description                                                        |
| -------------------------- | ------------------------------------------------------------------ |
| `ChangeOperation`          | `'INSERT' \| 'UPDATE' \| 'DELETE'`                                 |
| `PrimaryKey`               | `string \| number \| Record<string, string \| number>` (composite) |
| `RowImage` / `ColumnValue` | Column→value map / JSON-safe value                                 |
| `TrackOptions`             | `{ tables: readonly string[]; schema?: string }`                   |
| `TrackedTableRef`          | Tracked table reference (schema + name)                            |
| `FkRelation`               | Foreign key relation (parent/child table + columns)                |

---

## Exceptions

All errors extend `RevertDBError` (abstract, `code: string`) — catch by class
or by `error.code`:

| Class                | Code                | Thrown when                                                                |
| -------------------- | ------------------- | -------------------------------------------------------------------------- |
| `ConfigurationError` | `E_CONFIG`          | Invalid config / connection options / unsupported driver.                  |
| `ValidationError`    | `E_VALIDATION`      | Invalid identifiers, labels or arguments.                                  |
| `ConnectionError`    | `E_CONNECTION`      | Connect/ping/pool failures.                                                |
| `QueryError`         | `E_QUERY`           | SQL rejected by the server (includes MySQL error code where available).    |
| `TrackingError`      | `E_TRACKING`        | Trigger install/uninstall failure, naming collision.                       |
| `TableNotFoundError` | `E_TABLE_NOT_FOUND` | Referenced table does not exist.                                           |
| `ConflictError`      | `E_CONFLICT`        | Undo blocked; `.conflict` carries `UndoConflict`. **Nothing was mutated.** |
| `UndoNotFoundError`  | `E_UNDO_NOT_FOUND`  | Change/change set id not found, or nothing active left to undo.            |

```ts
import { RevertDBError, ConflictError, UndoNotFoundError } from 'revertdb';

try {
  await revert.undoLast();
} catch (error) {
  if (error instanceof ConflictError) {
    // error.conflict.reason — inspect and decide (retry later, force, ignore)
  } else if (error instanceof UndoNotFoundError) {
    // nothing to undo
  } else if (error instanceof RevertDBError) {
    // error.code — stable machine-readable string
  }
}
```

---

## Advanced exports

Building blocks exported for advanced/introspection use (most applications
only need `RevertDB`):

- **Drivers/managers**: `MySQLDriver`, `MySQLInspector`, `MySQLTriggerManager`,
  `MySQLForeignKeyInspector`, `MySQLHistoryRepository`, `HistoryManager`,
  `ChangeManager`, `ChangeRecorder`, `UndoManager`, `UndoExecutor`,
  `ChangeSetManager`
- **SQL builders**: `buildCreateTriggerStatements`, `buildDropTriggerStatements`,
  `triggerName`, `buildCompensation`, `buildStateReadSql`, `readCurrentState`,
  `primaryKeyParams`, `toSqlParam`, `deriveEncoding`, `stateExpression`
- **Undo helpers**: `orderChangesForUndo`, `detectConflict`, `diffColumns`,
  `buildPreview`, `compensatingActionFor`, `projectedState`,
  `alreadyRevertedConflict`
- **Contracts**: `DatabaseDriver`, `TransactionContext`, `SqlExecutor`,
  `HistoryRepository`, `ChangeTracker`, `QueryResult`, `TrackOptions`,
  `HistoryQuery`, `ForeignKeyInspector`, `BatchUndoExecutor`
- **Constants**: `HISTORY_SCHEMA` (`revertdb`), `HISTORY_TABLE` (`changes`),
  `CHANGESETS_TABLE` (`changesets`)
- **Identifier utils**: `assertIdentifier`, `isValidIdentifier`,
  `quoteIdentifier`, `quoteQualifiedName`, `splitQualifiedName`

> ⚠️ `revertdb` schema name is reserved for the library's own tables; the
> identifier utils validate `^[A-Za-z_$][A-Za-z0-9_$]*$` (max 64 chars).

## Known limitations

- MySQL 8.4 / InnoDB only (phases 1–4); capture is per-table and opt-in.
- `ON DELETE CASCADE` / `ON UPDATE CASCADE` actions do **not** fire triggers
  (MySQL behavior) — cascaded child changes are not captured. Use `RESTRICT`
  and delete children explicitly (e.g. inside `runChangeSet`) for full history.
- Session variables (`@revertdb_user`, `@revertdb_changeset_id`) only affect the
  connection they are set on — always set them inside `driver.transaction(tx)`,
  or use `runChangeSet` which handles this for you.
- Multi-table `DELETE`/`UPDATE` with immediate FK checks can fail natively in
  MySQL; RevertDB does not change that.
