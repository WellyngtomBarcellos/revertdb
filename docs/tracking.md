# Change Tracking — como funciona

Este documento descreve o mecanismo de captura implementado na Fase 2 do RevertDB.

## Visão geral

```
track({ tables: ['users'] })
        │
        ▼
┌─ ChangeManager ─────────────────────────────────────────────┐
│ 1. ensureHistoryStore()   CREATE SCHEMA/TABLE IF NOT EXISTS │
│ 2. MySQLInspector         information_schema (cols + PK)    │
│ 3. ChangeCapture          gera 3 CREATE TRIGGER estáticos   │
│ 4. MySQLTriggerManager    DROP IF EXISTS + CREATE           │
│ 5. ChangeRecorder         registry (meta_json)              │
└─────────────────────────────────────────────────────────────┘

DML na tabela rastreada
        │ (mesma transação — sem polling)
        ▼
AFTER INSERT/UPDATE/DELETE trigger ──► INSERT INTO revertdb.changes (...)
```

Como os triggers executam **sincronamente dentro da transação do DML**, um
`ROLLBACK` desfaz também as linhas de histórico escritas pelo trigger —
requisito atendido por construção (ADR-001).

## Triggers gerados

Para cada tabela rastreada são criados exatamente três triggers com nomes
`revertdb_ai_<tabela>`, `revertdb_au_<tabela>` e `revertdb_ad_<tabela>`
(truncados com sufixo hash quando excedem 64 caracteres).

Exemplo real para `app.users (id INT PK, name VARCHAR, balance DECIMAL, avatar LONGBLOB)`:

```sql
CREATE TRIGGER `revertdb_ai_users`
AFTER INSERT ON `app`.`users` FOR EACH ROW
INSERT INTO `revertdb`.`changes` (
  `id`, `changeset_id`, `schema_name`, `table_name`, `primary_key`, `operation`,
  `previous_state`, `new_state`, `changed_at_us`, `changed_at`,
  `user_id`, `connection_id`, `reverted_at_us`
) VALUES (
  UUID(), @revertdb_changeset_id, 'app', 'users',
  JSON_OBJECT('id', NEW.`id`),                 -- apenas a PK
  'INSERT',
  NULL,                                        -- sem estado anterior
  JSON_OBJECT('id', NEW.`id`, 'name', NEW.`name`,
              'balance', CAST(NEW.`balance` AS CHAR),
              'avatar', TO_BASE64(NEW.`avatar`)),  -- encodings (ADR-006)
  ROUND(UNIX_TIMESTAMP(NOW(6)) * 1000000),     -- epoch micros (ADR-005)
  UTC_TIMESTAMP(6),                            -- display UTC
  IFNULL(@revertdb_user, CURRENT_USER()),
  CONNECTION_ID(),
  NULL
);
```

O trigger de `UPDATE` envolve o INSERT em `BEGIN ... IF NOT (OLD.x <=> NEW.x AND ...)
THEN ... END IF; END`, descartando updates que não alteram nenhum valor
(`UPDATE t SET name = name` não gera registro).

## Encodings de valor (ADR-006)

| Tipo da coluna              | Expressão no trigger | JSON resultante | Leitura pelo driver           |
| --------------------------- | -------------------- | --------------- | ----------------------------- |
| numéricos, strings, JSON    | valor direto         | nativo          | idêntico                      |
| `DECIMAL`/`NUMERIC`         | `CAST(col AS CHAR)`  | string exata    | string                        |
| `BLOB`/`BINARY`/geométricos | `TO_BASE64(col)`     | string base64   | `Buffer` (canônico: base64)   |
| `BIT`                       | `BIN(col)`           | string `'0101'` | `Buffer` (canônico: `'0101'`) |
| `NULL` em qualquer tipo     | propaga              | `null`          | `null`                        |

Por que não usar `JSON_OBJECT` puro para `DECIMAL`: o MySQL converte DECIMAL em
_double_ dentro de JSON (perda de precisão). `CAST AS CHAR` preserva a escala
exata e coincide com a forma como o mysql2 lê DECIMAL — comparações futuras do
motor de undo casam sem ambiguidade.

O motor de undo (Fase 3) relê o estado atual com **as mesmas expressões**,
apenas sem o prefixo `NEW.`/`OLD.` (`SELECT JSON_OBJECT(...) FROM tabela`), o
que torna a comparação com `new_state`/`previous_state` canônica por
construção — sem normalização de `Date`/`Buffer`/precisão em JavaScript.

## Tabelas de livro-caixa (schema `revertdb`)

- **`revertdb.changes`** — append-only. PK `id` (CHAR(36)); índices em
  `(schema_name, table_name, changed_at_us)`, `(user_id, changed_at_us)`,
  `(changeset_id)`, `(reverted_at_us)`. Estados em colunas `JSON`.
- **`revertdb.tracked_tables`** — registry: PK `(schema_name, table_name)`,
  `meta_json` com colunas/PK estruturais (usado para resolver `recordId`
  primitivo e pelo motor de undo).
- **`revertdb.changesets`** — grupos de mudanças (Fase 4): PK `id` (CHAR(36)),
  `label`, `created_at_us`, `change_ids` (JSON, ordem de captura).

O schema `revertdb` é **reservado**: `track()` rejeita qualquer tentativa de
rastrear tabelas dentro dele (`ValidationError`).

## Contexto de usuário e ChangeSet

O trigger lê duas variáveis de sessão (indefinidas viram `NULL`):

| Variável                 | Efeito                                          |
| ------------------------ | ----------------------------------------------- |
| `@revertdb_user`         | substitui `CURRENT_USER()` no campo `user_id`   |
| `@revertdb_changeset_id` | vincula a mudança a um ChangeSet (implementado) |

**Limitação de pool:** variáveis de sessão pertencem à conexão. Com um pool de
conexões, elas só têm efeito se forem definidas **na mesma conexão** que executa
o DML — ou seja, dentro de `driver.transaction(async tx => { ... })`:

```ts
await revert.getDriver().transaction(async (tx) => {
  await tx.query("SET @revertdb_user = 'alice'");
  await tx.execute('UPDATE users SET name = ? WHERE id = ?', ['Ana', 10]);
  await tx.query('SET @revertdb_user = NULL'); // devolve a conexão limpa
});
```

O caminho correto para agrupar mudanças é `runChangeSet(label, fn)` (Fase 4),
que faz tudo isso automaticamente:

```ts
const changeSet = await revert.runChangeSet('checkout', async (tx) => {
  await tx.execute('UPDATE users SET balance = balance - ? WHERE id = ?', [10, 10]);
  await tx.execute('INSERT INTO orders (id, user_id) VALUES (?, ?)', [99, 10]);
});
// changeSet.changeIds → ids das mudanças em ordem de captura
// depois: await revert.undoChangeSet(changeSet.id)
```

`runChangeSet` define `@revertdb_changeset_id` na conexão da transação,
roda o callback, persiste `revertdb.changesets` **dentro da mesma
transação** e limpa a variável em `finally` (variáveis de sessão não são
transacionais — a conexão devolvida ao pool nunca pode voltar com a tag
stale). Todo o DML do callback precisa usar o `tx` recebido: DML emitido
pelo pool cai em outra conexão, não recebe a tag e pode commitar mesmo que
o callback depois sofra rollback.

## Privilegios necessários

Para a conta da aplicação:

- `SELECT` nas tabelas rastreadas (+ `INSERT`/`UPDATE`/`DELETE` para o DML normal);
- `TRIGGER` nas tabelas rastreadas;
- `SELECT, INSERT, UPDATE` em `revertdb.*`;
- `CREATE` no schema `revertdb` (apenas na primeira execução de `track()`).

Com binary logging ativo (padrão em produção), criar triggers com funções
não-determinísticas (`UUID()`, `NOW()`) exige `SUPER`/`SET_USER_ID` **ou**
`log_bin_trust_function_creators = 1`. Em ambientes gerenciados onde isso não é
possível, conceda `log_bin_trust_function_creators` ao usuário.

## Limitações conhecidas

1. **Sem SQL dinâmico em triggers** — o corpo é SQL estático gerado por tabela a
   partir de metadata validada (allowlist de identificadores).
2. **`BIGINT` fora de 2^53** — o tipo JSON do MySQL representa números como
   _double_; chaves/valores inteiros acima de `2^53` perdem precisão no estado
   JSON. Afeta apenas colunas de precisão extrema.
3. **`DATETIME`/`TIMESTAMP` nos estados** — gravados como string de parede (a
   mesma que a coluna armazena); a leitura pelo driver devolve `Date`. A
   canonicalização para comparação é responsabilidade do motor de undo (Fase 3).
4. **`AUTO_INCREMENT`** — desfazer um INSERT não restaura o contador (monótono
   por design no InnoDB).
5. **Ordenação de triggers** — triggers do RevertDB são criados após os
   existentes; se a tabela já tinha triggers, a ordem de execução entre eles é a
   ordem de criação (desde o MySQL 5.7.2 múltiplos triggers por evento são
   permitidos).
6. **Consulta por PK sem índice** — `JSON_CONTAINS(primary_key, ...)` faz
   varredura das mudanças da tabela; ok para volumes moderados, otimização
   futura com coluna gerada/indexada.
7. **Sem `CREATE TRIGGER IF NOT EXISTS`** — o install faz `DROP IF EXISTS` +
   `CREATE`; instalações concorrentes no mesmo instante podem se sobrepôr
   (falha visível como `QueryError`, segura de repetir).
8. **Ações de FK em cascada não disparam triggers** — o MySQL documenta que
   "cascaded foreign key actions do not activate triggers" (`enable_cascade_triggers`
   só existe desde o 9.7). Linhas filhas removidas/atualizadas por
   `ON DELETE CASCADE`/`ON UPDATE CASCADE` **não são capturadas**; desfazer a
   mudança do pai não as restaura. Para histórico completo, use
   `RESTRICT`/`NO ACTION` e delete os filhos explicitamente (ex.: dentro de
   `runChangeSet`).

## Replicação

Triggers são reproduzidos junto com o DML em réplicas (row-based e
statement-based). Como o histórico é gerado pelo próprio trigger, a réplica
constrói o mesmo `revertdb.changes` — desde que o schema `revertdb` exista na
réplica (crie-o com a mesma DDL, ex.: `mysqldump --no-data revertdb`).
