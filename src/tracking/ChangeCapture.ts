import { createHash } from 'node:crypto';

import { ValidationError } from '../exceptions/ValidationError';
import type { TableMetadata } from '../models/TableMetadata';
import { assertIdentifier } from '../utils/sqlIdentifiers';
import { stateExpression } from './columnEncoding';

/** Schema that owns all RevertDB bookkeeping tables. */
export const HISTORY_SCHEMA = 'revertdb';

/** Central append-only history table. */
export const HISTORY_TABLE = 'changes';

/** Table that groups changes into revertible units (Phase 4). */
export const CHANGESETS_TABLE = 'changesets';

/** Registry of tracked tables and their structural metadata. */
export const TRACKED_TABLES_TABLE = 'tracked_tables';

/** Epoch microseconds expression (authoritative capture time). */
export const SQL_EPOCH_MICROS = 'ROUND(UNIX_TIMESTAMP(NOW(6)) * 1000000)';

/** UTC wall-clock expression (human-readable display column). */
export const SQL_UTC_NOW = 'UTC_TIMESTAMP(6)';

const HASH_SUFFIX_LENGTH = 9; // "_" + 8 hex chars

/**
 * Deterministic trigger name: `revertdb_<ai|au|ad>_<table>`, truncated with a
 * stable hash suffix when it would exceed MySQL's 64-character limit.
 */
export function triggerName(event: 'INSERT' | 'UPDATE' | 'DELETE', table: string): string {
  const prefix = `revertdb_${event === 'INSERT' ? 'ai' : event === 'UPDATE' ? 'au' : 'ad'}_`;
  const full = `${prefix}${table}`;
  if (full.length <= 64) return full;
  const hash = createHash('sha1').update(table).digest('hex').slice(0, 8);
  const maxTablePart = 64 - prefix.length - HASH_SUFFIX_LENGTH;
  return `${prefix}${table.slice(0, maxTablePart)}_${hash}`;
}

function jsonLiteral(value: string): string {
  // Validated identifiers never contain quotes; escaping is defense-in-depth.
  return `'${value.replace(/'/g, "''")}'`;
}

function jsonRowImage(meta: TableMetadata, row: 'NEW' | 'OLD'): string {
  const parts = meta.columns.map(
    (column) => `${jsonLiteral(column.name)}, ${stateExpression(column, row)}`,
  );
  return `JSON_OBJECT(${parts.join(', ')})`;
}

function jsonPrimaryKey(meta: TableMetadata, row: 'NEW' | 'OLD'): string {
  const parts = meta.primaryKey.map((name) => {
    const column = meta.columns.find((c) => c.name === name);
    if (!column) {
      throw new ValidationError(`Primary key column "${name}" not found in table metadata`, {
        value: name,
      });
    }
    return `${jsonLiteral(column.name)}, ${stateExpression(column, row)}`;
  });
  return `JSON_OBJECT(${parts.join(', ')})`;
}

function insertIntoHistory(values: string[]): string {
  return (
    'INSERT INTO ' +
    `\`${HISTORY_SCHEMA}\`.\`${HISTORY_TABLE}\` (` +
    '`id`, `changeset_id`, `schema_name`, `table_name`, `primary_key`, `operation`, ' +
    '`previous_state`, `new_state`, `changed_at_us`, `changed_at`, ' +
    '`user_id`, `connection_id`, `reverted_at_us`' +
    ') VALUES (' +
    values.join(', ') +
    ')'
  );
}

function validateMeta(meta: TableMetadata): void {
  assertIdentifier(meta.schema, 'schema name');
  assertIdentifier(meta.table, 'table name');
  if (meta.columns.length === 0) {
    throw new ValidationError(`Table "${meta.schema}.${meta.table}" has no columns`);
  }
  if (meta.primaryKey.length === 0) {
    throw new ValidationError(
      `Table "${meta.schema}.${meta.table}" has no primary key; RevertDB requires one`,
      { value: meta.table },
    );
  }
  for (const column of meta.columns) {
    assertIdentifier(column.name, 'column name');
  }
}

/**
 * Build the three `CREATE TRIGGER` statements (INSERT/UPDATE/DELETE) that
 * capture changes on `meta`'s table into the history table.
 *
 * Pure function — unit-testable without a database. The statements are
 * static SQL assembled from validated metadata (MySQL forbids dynamic SQL
 * inside triggers; see docs/architecture.md ADR-001).
 */
export function buildCreateTriggerStatements(meta: TableMetadata): string[] {
  validateMeta(meta);
  const schemaRef = `\`${meta.schema}\`.\`${meta.table}\``;
  const commonCtx = [
    'UUID()',
    '@revertdb_changeset_id',
    jsonLiteral(meta.schema),
    jsonLiteral(meta.table),
  ];
  const tailCtx = [
    SQL_EPOCH_MICROS,
    SQL_UTC_NOW,
    'IFNULL(@revertdb_user, CURRENT_USER())',
    'CONNECTION_ID()',
  ];

  const insertTrigger =
    `CREATE TRIGGER \`${triggerName('INSERT', meta.table)}\` ` +
    `AFTER INSERT ON ${schemaRef} FOR EACH ROW ` +
    insertIntoHistory([
      ...commonCtx,
      jsonPrimaryKey(meta, 'NEW'),
      "'INSERT'",
      'NULL',
      jsonRowImage(meta, 'NEW'),
      ...tailCtx,
      'NULL',
    ]);

  const updateTrigger =
    `CREATE TRIGGER \`${triggerName('UPDATE', meta.table)}\` ` +
    `AFTER UPDATE ON ${schemaRef} FOR EACH ROW BEGIN ` +
    `IF NOT (${meta.columns
      .map((column) => `OLD.\`${column.name}\` <=> NEW.\`${column.name}\``)
      .join(' AND ')}) THEN ` +
    insertIntoHistory([
      ...commonCtx,
      jsonPrimaryKey(meta, 'NEW'),
      "'UPDATE'",
      jsonRowImage(meta, 'OLD'),
      jsonRowImage(meta, 'NEW'),
      ...tailCtx,
      'NULL',
    ]) +
    '; END IF; END';

  const deleteTrigger =
    `CREATE TRIGGER \`${triggerName('DELETE', meta.table)}\` ` +
    `AFTER DELETE ON ${schemaRef} FOR EACH ROW ` +
    insertIntoHistory([
      ...commonCtx,
      jsonPrimaryKey(meta, 'OLD'),
      "'DELETE'",
      jsonRowImage(meta, 'OLD'),
      'NULL',
      ...tailCtx,
      'NULL',
    ]);

  return [insertTrigger, updateTrigger, deleteTrigger];
}

/**
 * Build the three idempotent `DROP TRIGGER IF EXISTS` statements for a table.
 * Used before (re)creating triggers so `track()` can be called repeatedly.
 */
export function buildDropTriggerStatements(schema: string, table: string): string[] {
  assertIdentifier(schema, 'schema name');
  assertIdentifier(table, 'table name');
  return (['INSERT', 'UPDATE', 'DELETE'] as const).map(
    (event) => `DROP TRIGGER IF EXISTS \`${schema}\`.\`${triggerName(event, table)}\``,
  );
}
