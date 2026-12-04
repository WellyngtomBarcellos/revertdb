# RevertDB

[![CI](https://github.com/WellyngtomBarcellos/revertdb/actions/workflows/ci.yml/badge.svg)](https://github.com/WellyngtomBarcellos/revertdb/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Node.js](https://img.shields.io/badge/node-%E2%89%A520-brightgreen.svg)](https://nodejs.org)

**Uma versão do histórico do seu banco de dados.**

O RevertDB é uma biblioteca TypeScript que adiciona histórico com Git e undo a bancos de
dados relacionais. Ele captura todo `INSERT`, `UPDATE` e `DELETE` — mesmo após o `COMMIT` —
e permite reverter um por um ou em grupos (`ChangeSet`s), com detecção de conflitos robusta
para que um revert nunca sobrescreva silenciosamente o trabalho de outra pessoa.

- **Core sem framework** — roda em Node.js puro, sem Express/Nest.
- **MySQL 8.4+ / InnoDB** — captura via triggers, transacional por design.
- **Undo compensatório** — insert ↔ delete, update ↔ restore, com previews.
- **Detecção de conflitos** — comparação otimista de estado antes de cada revert.

## Status

| Fase | Escopo                                             | Status       |
| ---- | -------------------------------------------------- | ------------ |
| 1    | Fundação (config, driver, contratos)               | ✅ concluído |
| 2    | Change tracking (triggers, consultas de histórico) | ✅ concluído |
| 3    | Motor de undo (ops compensatórias, preview)        | ✅ concluído |
| 4    | ChangeSets (revert em grupo, ordenação de FK)      | ✅ concluído |
| 5    | DX (docs, examples, CI)                            | ✅ concluído |

## Instalação

```bash
npm install revertdb
```

Requer Node.js ≥ 20 e um servidor MySQL 8.4+ (InnoDB).

## Privilégios MySQL obrigatórios

O RevertDB mantém o histórico em um schema dedicado `revertdb` e instala triggers de
captura nas tabelas que você monitora, então o usuário MySQL que faz a conexão precisa de:

| Escopo            | Privilégios                                                   | Por quê                                       |
| ----------------- | ------------------------------------------------------------- | --------------------------------------------- |
| global (`*.*`)    | `CREATE`                                                      | criar o schema de histórico `revertdb`        |
| `revertdb.*`      | `SELECT, INSERT, UPDATE, DELETE`                              | histórico, change sets e registry de tracking |
| schema monitorado | `SELECT, INSERT, UPDATE, DELETE`, `TRIGGER`, `CREATE`, `DROP` | triggers de captura + o DML normal do seu app |

```sql
GRANT CREATE ON *.* TO 'app'@'%';
GRANT SELECT, INSERT, UPDATE, DELETE ON revertdb.* TO 'app'@'%';
```

Dois detalhes do servidor (ambos aparecem em setups reais):

- **Binary logging** (ligado por padrão no MySQL 8): criar triggers sem `SUPER`
  exige `log_bin_trust_function_creators = 1`, senão `track()` falha com errno 1419.
  Como admin: `SET PERSIST log_bin_trust_function_creators = 1;`
- **`caching_sha2_password`** (padrão no MySQL 8): a autenticação completa via TCP puro
  precisa da chave pública RSA do servidor. O driver define `allowPublicKeyRetrieval: true`
  por padrão para funcionar fora da caixa; passe `allowPublicKeyRetrieval: false` para
  exigir TLS.

## Início rápido

As configurações de conexão vêm do ambiente — copie o template e edite uma vez
(`.env` está no gitignore):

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

// ... a aplicação faz DML normalmente; cada operação vira uma linha em
// revertdb.changes — e é desfeita junto com ROLLBACK, se houver.

// Histórico de um registro (mais recente primeiro, limite padrão 100)
const history = await revert.history({ table: 'users', recordId: 10 });

// Uma operação específica
const change = await revert.getChange('2cb14b8d-ef3c-11f1-9a50-0ec55bfb4bce');

// Filtros: período, usuário, ChangeSet, apenas não-revertidas
await revert.history({
  table: 'users',
  from: new Date('2026-01-01'),
  userId: 'alice@%',
  activeOnly: true,
});

// --- Undo (Fase 3) ---

// O que aconteceria se eu desfizesse esta operação? (somente leitura)
const preview = await revert.preview(change!.id);
// { compensatingAction: 'UPDATE', canUndo, conflict, currentState, stateAfterUndo }

// Desfaz a operação dentro de uma transação; se o registro mudou depois,
// nada é alterado e um ConflictError é lançado (nunca sobrescreve em silêncio).
try {
  await revert.undo(change!.id);
} catch (error) {
  if (error instanceof ConflictError) {
    console.log(error.conflict.reason); // 'STATE_DIVERGED' | 'ROW_MISSING' | ...
  }
}

// Desfaz a operação mais recente ainda ativa
await revert.undoLast();

// Opt-in explícito para forçar a compensação mesmo com divergência:
await revert.undo(change!.id, { strategy: 'force' });

// --- ChangeSets (Fase 4) ---

// Agrupa várias operações em uma unidade revertível. O DML precisa usar o
// tx recebido: assim tudo (dados, mudanças capturadas e o próprio conjunto)
// commita ou sofre rollback em bloco.
const changeSet = await revert.runChangeSet('checkout', async (tx) => {
  await tx.execute('UPDATE users SET balance = balance - ? WHERE id = ?', [10, 10]);
  await tx.execute('INSERT INTO orders (id, user_id) VALUES (?, ?)', [99, 10]);
});
// changeSet.changeIds → ids das mudanças em ordem de captura

// Desfaz o conjunto inteiro em UMA transação, em ordem que mantém as
// foreign keys válidas a cada compensação. Mudanças já revertidas são
// puladas — um conjunto parcialmente desfeito pode ser retomado chamando
// de novo. Conflito no meio → nada é alterado (rollback total).
const previews = await revert.undoChangeSet(changeSet.id);
// [{ change, compensatingAction, canUndo, conflict, currentState, stateAfterUndo }, ...]

await revert.untrack(['users']); // remove triggers, preserva o histórico
await revert.disconnect();
```

Documentação:

- [docs/api.md](docs/api.md) — referência completa da API (config, métodos, tipos, exceções)
- [docs/architecture.md](docs/architecture.md) — roadmap e decisões de design (ADRs)
- [docs/tracking.md](docs/tracking.md) — como a captura funciona (triggers, encodings, limites)
- [CHANGELOG.md](CHANGELOG.md) — notas de release

Demos executáveis (precisam do banco de testes rodando):

```bash
npm run example:basic     # track → history → preview → undo → change sets
npm run example:conflict  # conflito STATE_DIVERGED + strategy: 'force'
```

## Desenvolvimento

```bash
npm install
cp .env.example .env      # opcional — testes/examples usam o banco do compose por padrão
npm run test:db:up        # sobe o container MySQL 8.4 de testes (Docker)
npm test                  # testes de unidade + integração
npm run test:db:down      # para e remove o container
npm run verify            # typecheck + lint + format:check + test + build
```

Ative/desative a captura nas suas tabelas direto do terminal (usa `DB_*` do `.env`):

```bash
npm run track                     # inventário: tabelas, PKs, status de tracking
npm run track -- users posts      # instala os triggers de captura
npm run track -- --untrack posts  # remove a captura (histórico preservado)
npm run undo -- <change-id>       # reverte uma mudança (preview antes: --dry-run)
npm run undo -- --last            # reverte a mudança ativa mais recente
revert --last                     # alias de "undo --last"
revert --id <change-id>           # alias de "undo <change-id>"
revert --preview [<change-id>]    # alias de "undo --dry-run [<change-id>]" (última se omitido)
```

Os testes de integração são pulados automaticamente quando o banco de testes não está
acessível, então `npm test` fica verde mesmo sem Docker.

## Licença

MIT — veja [LICENSE](LICENSE).
