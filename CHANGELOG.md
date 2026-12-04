# Changelog

Todas as mudanças notáveis deste projeto serão documentadas neste arquivo.

O formato é baseado em [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
e este projeto adere ao [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.2.0] - 2026-12-04

### Adicionado

- Interface web local (`npx -p revertdb revertdb-ui`): lista do histórico com filtros, diff
  antes/depois por coluna e restauração com poucos cliques, com preview de conflito e
  opção `force` exibida apenas quando ela é efetiva. Servidor em `127.0.0.1` que
  serve `ui/dist` e expõe a API JSON (`/api/health`, `/api/tables`, `/api/changes`,
  `/api/changes/:id`, `POST /api/changes/:id/undo`).

## [0.1.1] - 2026-12-04

### Adicionado

- `.env.example` incluído no pacote publicado (template das variáveis `DB_*`
  e `REVERTDB_TEST_*`), para quem instalar saber quais variáveis configurar.

### Corrigido

- `dotenv` movido de `devDependencies` para `dependencies` — sem isso o binário
  `revert` publicado falhava com `ERR_MODULE_NOT_FOUND`.
- Encoding corrigido em `README.md`, `CHANGELOG.md` e `.env.example` (mojibake
  UTF-8 lido como CP1252).

## [0.1.0] - 2026-12-03

Primeiro release: histórico com Git e undo para MySQL 8.4+ / InnoDB.

### Adicionado

#### Fase 1 — Fundação

- Ponto de entrada `RevertDB` com `RevertDBConfig` validado (`driver: 'mysql'`).
- `MySQLDriver` — conexões em pool, suporte a transação, `execute()`
  (prepared statements) e protocolos `query()`, `connect()` verificado por `ping`.
- Opção de conexão `allowPublicKeyRetrieval` (padrão `true`) para o
  `caching_sha2_password` do MySQL 8 funcionar via TCP puro desde já (cache de
  autenticação frio / após restart do servidor); defina `false` para exigir TLS.
- Hierarquia de exceções tipada estendendo `RevertDBError` com `code`s estáveis
  (`E_CONFIG`, `E_VALIDATION`, `E_CONNECTION`, `E_QUERY`, `E_TRACKING`,
  `E_TABLE_NOT_FOUND`, `E_CONFLICT`, `E_UNDO_NOT_FOUND`).
- Validação de identificadores (`^[A-Za-z_$][A-Za-z0-9_$]*$`, ≤ 64 chars) para
  todos os identificadores interpolados no SQL; schema `revertdb` reservado.

#### Fase 2 — Change tracking

- `track()` / `untrack()` / `listTracked()` / `isTracking()` — triggers de
  `INSERT`/`UPDATE`/`DELETE` por tabela escrevendo em `revertdb.changes` **na
  mesma transação** do DML (um `ROLLBACK` descarta o histórico também).
- `history()` — consultas com as mais recentes primeiro, filtradas por tabela,
  chave primária, período, usuário, change set, `activeOnly`, `limit`/`offset`;
  `getChange()` por id.
- Encodings completos de estado de coluna: `DECIMAL` (seguro quanto à precisão),
  `BLOB` → base64, `BIT`, `JSON`, colunas geradas, chaves primárias compostas.
- Variáveis de contexto de sessão `@revertdb_user` e `@revertdb_changeset_id`
  (apenas na mesma conexão; ver docs/tracking.md).

#### Fase 3 — Motor de undo

- `preview()` — análise somente leitura: ação compensatória, `canUndo`, conflito,
  estado atual e projetado da linha.
- `undo()` — revert compensatório atômico (`INSERT ↔ DELETE`, `UPDATE` → restaura)
  com detecção otimista de conflitos: `ALREADY_REVERTED`, `TABLE_MISSING`,
  `UNTRACKED_TABLE`, `ROW_MISSING`, `ROW_EXISTS`, `STATE_DIVERGED`.
  Nada é mutado quando um conflito é lançado.
- `undoLast()` — reverte a mudança ativa mais recente.
- `strategy: 'force'` opt-in para contornar as verificações de divergência;
  retry de deadlock/lock-wait; compensações seladas como revertidas na mesma transação.

#### Fase 4 — ChangeSets

- `runChangeSet(label, fn)` — agrupa toda mudança capturada dentro de `fn(tx)` em
  uma unidade revertível persistida atomicamente com o DML; tag de sessão limpa
  no `finally`.
- `undoChangeSet(id)` — reverte o conjunto inteiro em **uma transação**:
  - ordenação ciente de FK (Kahn) para cada compensação manter as foreign keys
    válidas, incluindo autorreferências com timestamps de escopo de statement iguais;
  - mudanças já revertidas são puladas (conjuntos parcialmente aplicados são retomáveis);
  - conflito no meio faz rollback do lote inteiro;
  - retorna um `UndoPreview` por mudança, mais recente primeiro.
- `UndoExecutor.executeBatch()` — compensações em lote com
  `mode: 'throw' | 'skip'` e rechecagem de `reverted_at_us` no nível da linha.
- `MySQLForeignKeyInspector` — relações de FK a partir do `information_schema`
  (constraints compostas, lookup com row constructor).
- `saveChangeSet()` aceita um executor opcional para persistência transacional.

#### DX (fase 5, em andamento)

- CI no GitHub Actions (Node 20/22/24, serviço MySQL 8.4, gate completo).
- `docs/api.md` — referência completa da API pública.
- `examples/` executáveis contra o banco de testes do Docker.
- CLI `npm run track` — inventário das tabelas da aplicação (linhas, PK, status
  de tracking) e ativação/remoção da captura pelo terminal (`DB_*` do `.env`).
- CLI `npm run undo` — preview e revert de uma mudança por id (ou `--last`,
  `--dry-run`, `--force`) pelo terminal.
- Aliases do comando `revert` para a CLI de undo: `revert --last`,
  `revert --id <change-id>`, `revert --preview [<change-id>]`.
- Documentação de privilégios obrigatórios (global `CREATE`, DML em `revertdb.*`,
  `TRIGGER`, `log_bin_trust_function_creators`) no README e na referência da API.

### Limitações conhecidas

- Apenas MySQL 8.4 / InnoDB; a captura é opt-in por tabela.
- Ações de foreign key em cascata não disparam triggers (comportamento do MySQL) —
  linhas filhas alteradas por `ON DELETE CASCADE`/`ON UPDATE CASCADE` não são capturadas.
- Variáveis de sessão não cruzam conexões em pool (tratado por `runChangeSet`;
  ver docs/tracking.md).

[0.2.0]: https://github.com/WellyngtomBarcellos/revertdb/releases/tag/v0.2.0
[0.1.1]: https://github.com/WellyngtomBarcellos/revertdb/releases/tag/v0.1.1
[0.1.0]: https://github.com/WellyngtomBarcellos/revertdb/releases/tag/v0.1.0
