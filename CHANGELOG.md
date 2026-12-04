# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.1.0] - 2026-12-03

First release: Git-like history and undo for MySQL 8.4+ / InnoDB.

### Added

#### Phase 1 â€” Foundation

- `RevertDB` entry point with validated `RevertDBConfig` (`driver: 'mysql'`).
- `MySQLDriver` â€” pooled connections, transaction support, `execute()`
  (prepared statements) and `query()` protocols, `ping`-verified `connect()`.
- `allowPublicKeyRetrieval` connection option (default `true`) so MySQL 8's
  `caching_sha2_password` works over plain TCP out of the box (cold auth
  cache / after server restarts); set `false` to require TLS.
- Typed exception hierarchy extending `RevertDBError` with stable `code`s
  (`E_CONFIG`, `E_VALIDATION`, `E_CONNECTION`, `E_QUERY`, `E_TRACKING`,
  `E_TABLE_NOT_FOUND`, `E_CONFLICT`, `E_UNDO_NOT_FOUND`).
- Identifier validation (`^[A-Za-z_$][A-Za-z0-9_$]*$`, â‰¤ 64 chars) for all
  interpolated SQL identifiers; `revertdb` schema reserved.

#### Phase 2 â€” Change tracking

- `track()` / `untrack()` / `listTracked()` / `isTracking()` â€” per-table
  `INSERT`/`UPDATE`/`DELETE` triggers writing to `revertdb.changes` **in the
  same transaction** as the DML (a `ROLLBACK` discards history too).
- `history()` â€” newest-first queries filtered by table, primary key, period,
  user, change set, `activeOnly`, `limit`/`offset`; `getChange()` by id.
- Full column state encodings: `DECIMAL` (precision-safe), `BLOB` â†’ base64,
  `BIT`, `JSON`, generated columns, composite primary keys.
- Session context variables `@revertdb_user` and `@revertdb_changeset_id`
  (same-connection only; see docs/tracking.md).

#### Phase 3 â€” Undo engine

- `preview()` â€” read-only analysis: compensating action, `canUndo`, conflict,
  current and projected row states.
- `undo()` â€” atomic compensating revert (`INSERT â†” DELETE`, `UPDATE` â†’ restore)
  with optimistic conflict detection: `ALREADY_REVERTED`, `TABLE_MISSING`,
  `UNTRACKED_TABLE`, `ROW_MISSING`, `ROW_EXISTS`, `STATE_DIVERGED`.
  Nothing is mutated when a conflict is thrown.
- `undoLast()` â€” revert the most recent active change.
- `strategy: 'force'` opt-in to bypass divergence checks; deadlock/lock-wait
  retry; compensations sealed as reverted inside the same transaction.

#### Phase 4 â€” ChangeSets

- `runChangeSet(label, fn)` â€” groups every change captured inside `fn(tx)` into
  one revertible unit persisted atomically with the DML; session tag cleaned up
  in `finally`.
- `undoChangeSet(id)` â€” reverts the whole set in **one transaction**:
  - FK-aware ordering (Kahn) so each compensation keeps foreign keys valid,
    including self-references with equal statement-scoped timestamps;
  - already-reverted changes are skipped (partially applied sets are resumable);
  - mid-set conflict rolls the entire batch back;
  - returns one `UndoPreview` per change, newest first.
- `UndoExecutor.executeBatch()` â€” batched compensations with
  `mode: 'throw' | 'skip'` and row-level recheck of `reverted_at_us`.
- `MySQLForeignKeyInspector` â€” FK relations from `information_schema`
  (composite constraints, row-constructor lookup).
- `saveChangeSet()` accepts an optional executor for transactional persistence.

#### DX (phase 5, in progress)

- GitHub Actions CI (Node 20/22/24, MySQL 8.4 service, full gate).
- `docs/api.md` â€” complete public API reference.
- Runnable `examples/` against the Docker test database.
- `npm run track` CLI â€” inventory application tables (rows, PK, tracked
  status) and enable/remove capture from the terminal (`DB_*` from `.env`).
- `npm run undo` CLI â€” preview and revert a change by id (or `--last`,
- `revert` command aliases for the undo CLI: `revert --last`,
  `revert --id <change-id>`, `revert --preview [<change-id>]`.
  `--dry-run`, `--force`) from the terminal.
- Required-privileges documentation (global `CREATE`, `revertdb.*` DML,
  `TRIGGER`, `log_bin_trust_function_creators`) in README and API reference.

### Known limitations

- MySQL 8.4 / InnoDB only; capture is opt-in per table.
- Cascaded foreign key actions do not fire triggers (MySQL behavior) â€” child
  rows changed by `ON DELETE CASCADE`/`ON UPDATE CASCADE` are not captured.
- Session variables do not cross pooled connections (handled by
  `runChangeSet`; see docs/tracking.md).

[0.1.0]: https://github.com/WellyngtomBarcellos/revertdb/releases/tag/v0.1.0
