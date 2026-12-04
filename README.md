# RevertDB

[![CI](https://github.com/WellyngtomBarcellos/revertdb/actions/workflows/ci.yml/badge.svg)](https://github.com/WellyngtomBarcellos/revertdb/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Node.js](https://img.shields.io/badge/node-%E2%89%A520-brightgreen.svg)](https://nodejs.org)

**A version history for your database.**

RevertDB is a TypeScript library that adds Git-like history and undo to relational databases.
It captures every `INSERT`, `UPDATE` and `DELETE` â€” even after `COMMIT` â€” and lets you revert
them individually or in groups (`ChangeSet`s), with robust conflict detection so a revert never
silently overwrites someone else's work.

- **Framework-free core** â€” runs in plain Node.js, no Express/Nest required.
- **MySQL 8.4+ / InnoDB** â€” capture via triggers, transactional by design.
- **Compensating undo** â€” insert â†” delete, update â†” restore, with previews.
- **Conflict detection** â€” optimistic state comparison before every revert.

## Status

| Phase | Scope                                       | Status   |
| ----- | ------------------------------------------- | -------- |
| 1     | Foundation (config, driver, contracts)      | âœ… done |
| 2     | Change tracking (triggers, history queries) | âœ… done |
| 3     | Undo engine (compensating ops, preview)     | âœ… done |
| 4     | ChangeSets (group revert, FK ordering)      | âœ… done |
| 5     | DX (docs, examples, CI)                     | âœ… done |

## Installation

```bash
npm install revertdb
```

Requires Node.js â‰¥ 20 and a MySQL 8.4+ server (InnoDB).

## Required MySQL privileges

RevertDB keeps its history in a dedicated `revertdb` schema and installs
capture triggers on the tables you track, so the connecting user needs:

| Scope          | Privileges                                                    | Why                                        |
| -------------- | ------------------------------------------------------------- | ------------------------------------------ |
| global (`*.*`) | `CREATE`                                                      | create the `revertdb` history schema       |
| `revertdb.*`   | `SELECT, INSERT, UPDATE, DELETE`                              | history, change sets and tracking registry |
| tracked schema | `SELECT, INSERT, UPDATE, DELETE`, `TRIGGER`, `CREATE`, `DROP` | capture triggers + your app's normal DML   |

```sql
GRANT CREATE ON *.* TO 'app'@'%';
GRANT SELECT, INSERT, UPDATE, DELETE ON revertdb.* TO 'app'@'%';
```

Two server-side gotchas (both hit in real setups):

- **Binary logging** (on by default in MySQL 8): creating triggers without
  `SUPER` requires `log_bin_trust_function_creators = 1`, otherwise `track()`
  fails with errno 1419. As an admin: `SET PERSIST log_bin_trust_function_creators = 1;`
- **`caching_sha2_password`** (default in MySQL 8): full authentication over
  plain TCP needs the server's RSA public key. The driver sets
  `allowPublicKeyRetrieval: true` by default so this works out of the box;
  pass `allowPublicKeyRetrieval: false` to require TLS instead.

## Quick start

Connection settings come from the environment â€” copy the template and edit it
once (`.env` is gitignored):

```bash
cp .env.example .env
```

```ts
import { RevertDB, ConflictError } from 'revertdb';

const revert = new RevertDB({
  driver: 'mysql',
  connection: {
    host: process.env.DB_HOST ?? 'localhost',
    port: Number(process.env.DB_PORT ?? 3306),
    user: process.env.DB_USER ?? 'root',
    password: process.env.DB_PASSWORD ?? '',
    database: process.env.DB_NAME ?? 'application',
  },
});

await revert.connect();

// Instala triggers de captura (INSERT/UPDATE/DELETE) nas tabelas
await revert.track({ tables: ['users', 'posts', 'comments'] });

// ... a aplicaÃ§Ã£o faz DML normalmente; cada operaÃ§Ã£o vira uma linha em
// revertdb.changes â€” e Ã© desfeita junto com ROLLBACK, se houver.

// HistÃ³rico de um registro (mais recente primeiro, limite padrÃ£o 100)
const history = await revert.history({ table: 'users', recordId: 10 });

// Uma operaÃ§Ã£o especÃ­fica
const change = await revert.getChange('2cb14b8d-ef3c-11f1-9a50-0ec55bfb4bce');

// Filtros: perÃ­odo, usuÃ¡rio, ChangeSet, apenas nÃ£o-revertidas
await revert.history({
  table: 'users',
  from: new Date('2026-01-01'),
  userId: 'alice@%',
  activeOnly: true,
});

// --- Undo (Fase 3) ---

// O que aconteceria se eu desfizesse esta operaÃ§Ã£o? (somente leitura)
const preview = await revert.preview(change!.id);
// { compensatingAction: 'UPDATE', canUndo, conflict, currentState, stateAfterUndo }

// Desfaz a operaÃ§Ã£o dentro de uma transaÃ§Ã£o; se o registro mudou depois,
// nada Ã© alterado e um ConflictError Ã© lanÃ§ado (nunca sobrescreve em silÃªncio).
try {
  await revert.undo(change!.id);
} catch (error) {
  if (error instanceof ConflictError) {
    console.log(error.conflict.reason); // 'STATE_DIVERGED' | 'ROW_MISSING' | ...
  }
}

// Desfaz a operaÃ§Ã£o mais recente ainda ativa
await revert.undoLast();

// Opt-in explÃ­cito para forÃ§ar a compensaÃ§Ã£o mesmo com divergÃªncia:
await revert.undo(change!.id, { strategy: 'force' });

// --- ChangeSets (Fase 4) ---

// Agrupa vÃ¡rias operaÃ§Ãµes em uma unidade revertÃ­vel. O DML precisa usar o
// tx recebido: assim tudo (dados, mudanÃ§as capturadas e o prÃ³prio conjunto)
// commita ou sofre rollback em bloco.
const changeSet = await revert.runChangeSet('checkout', async (tx) => {
  await tx.execute('UPDATE users SET balance = balance - ? WHERE id = ?', [10, 10]);
  await tx.execute('INSERT INTO orders (id, user_id) VALUES (?, ?)', [99, 10]);
});
// changeSet.changeIds â†’ ids das mudanÃ§as em ordem de captura

// Desfaz o conjunto inteiro em UMA transaÃ§Ã£o, em ordem que mantÃ©m as
// foreign keys vÃ¡lidas a cada compensaÃ§Ã£o. MudanÃ§as jÃ¡ revertidas sÃ£o
// puladas â€” um conjunto parcialmente desfeito pode ser retomado chamando
// de novo. Conflito no meio â†’ nada Ã© alterado (rollback total).
const previews = await revert.undoChangeSet(changeSet.id);
// [{ change, compensatingAction, canUndo, conflict, currentState, stateAfterUndo }, ...]

await revert.untrack(['users']); // remove triggers, preserva o histÃ³rico
await revert.disconnect();
```

Docs:

- [docs/api.md](docs/api.md) â€” full API reference (config, methods, types, exceptions)
- [docs/architecture.md](docs/architecture.md) â€” roadmap and design decisions (ADRs)
- [docs/tracking.md](docs/tracking.md) â€” how capture works (triggers, encodings, limits)
- [CHANGELOG.md](CHANGELOG.md) â€” release notes

Runnable demos (need the test database running):

```bash
npm run example:basic     # track â†’ history â†’ preview â†’ undo â†’ change sets
npm run example:conflict  # STATE_DIVERGED conflict + strategy: 'force'
```

## Development

```bash
npm install
cp .env.example .env      # optional â€” tests/examples default to the compose DB
npm run test:db:up        # start MySQL 8.4 test container (Docker)
npm test                  # unit + integration tests
npm run test:db:down      # stop and remove the container
npm run verify            # typecheck + lint + format:check + test + build
```

Enable/change capture on your application tables straight from the terminal
(uses `DB_*` from `.env`):

```bash
npm run track                     # inventory: tables, PKs, tracked status
npm run track -- users posts      # install capture triggers
npm run track -- --untrack posts  # remove capture (history is preserved)
npm run undo -- <change-id>       # revert one change (preview first: --dry-run)
npm run undo -- --last            # revert the most recent active change
revert --last                    # alias of "undo --last"
revert --id <change-id>          # alias of "undo <change-id>"
revert --preview [<change-id>]  # alias of "undo --dry-run [<change-id>]" (last if omitted)
```

Integration tests are skipped automatically when the test database is unreachable,
so `npm test` stays green without Docker.

## License

MIT â€” see [LICENSE](LICENSE).
