import type { SqlExecutor } from '../contracts/DatabaseDriver';
import { QueryError } from '../exceptions/QueryError';
import { ValidationError } from '../exceptions/ValidationError';
import type { Change, ColumnValue, PrimaryKey, RowImage } from '../models/Change';
import type { ColumnMetadata, TableMetadata } from '../models/TableMetadata';
import { deriveEncoding, stateExpression } from '../tracking/columnEncoding';
import { assertIdentifier } from '../utils/sqlIdentifiers';
import { dateToMicros, microsToUtcSqlString } from '../utils/time';

/** Resulting DML of a compensation, with bound parameters. */
export interface CompensatingStatement {
  sql: string;
  params: unknown[];
}

/** MySQL error: table does not exist. */
const ER_NO_SUCH_TABLE = 1146;
/** MySQL error: deadlock victim. */
const ER_LOCK_DEADLOCK = 1213;
/** MySQL error: lock wait timeout. */
const ER_LOCK_WAIT_TIMEOUT = 1205;

/** Whether an error means the origin table was dropped. */
export function isTableMissing(error: unknown): boolean {
  return error instanceof QueryError && error.errno === ER_NO_SUCH_TABLE;
}

/** Whether an error is a transient lock failure worth retrying. */
export function isRetryableLockError(error: unknown): boolean {
  return (
    error instanceof QueryError &&
    (error.errno === ER_LOCK_DEADLOCK || error.errno === ER_LOCK_WAIT_TIMEOUT)
  );
}

function sqlStringLiteral(value: string): string {
  // Validated identifiers never contain quotes; escaping is defense-in-depth.
  return `'${value.replace(/'/g, "''")}'`;
}

/** Safe rendering of an arbitrary value for error messages. */
function displayValue(value: unknown): string {
  switch (typeof value) {
    case 'string':
      return value;
    case 'number':
    case 'boolean':
    case 'bigint':
      return String(value);
    case 'undefined':
      return 'undefined';
    case 'object':
      return value === null ? 'null' : (JSON.stringify(value) ?? '[object]');
    default:
      return Object.prototype.toString.call(value);
  }
}

function requireColumn(meta: TableMetadata, name: string): ColumnMetadata {
  const column = meta.columns.find((c) => c.name === name);
  if (!column) {
    throw new ValidationError(`Column "${name}" not found in table metadata`, { value: name });
  }
  return column;
}

/**
 * Convert a captured row-image value back into a SQL parameter for the
 * column's encoding — the inverse of the trigger's `stateExpression`:
 *
 * - `base64` → `Buffer` (BLOB/BINARY payloads)
 * - `bit`    → `Buffer` sized to `bit(N)` (binary string from `BIN()`)
 * - `json`   → JSON text (mysql2 would not stringify objects itself)
 * - `Date`   → `DATETIME(6)` literal (row images normally hold strings)
 * - everything else passes through unchanged.
 */
export function toSqlParam(value: unknown, column: ColumnMetadata): unknown {
  if (value === null || value === undefined) return null;
  const encoding = deriveEncoding(column.dataType);

  if (encoding === 'base64') {
    if (Buffer.isBuffer(value)) return value;
    if (typeof value === 'string') return Buffer.from(value, 'base64');
    throw new ValidationError(`Invalid base64 value for column "${column.name}": expected string`, {
      value: displayValue(value),
    });
  }

  if (encoding === 'bit') {
    if (Buffer.isBuffer(value)) return value;
    if (typeof value === 'string') return bitToBuffer(value, column.columnType);
    throw new ValidationError(
      `Invalid bit value for column "${column.name}": expected 0/1 string`,
      { value: displayValue(value) },
    );
  }

  if (column.dataType.toLowerCase() === 'json') {
    return JSON.stringify(value);
  }

  if (value instanceof Date) {
    return microsToUtcSqlString(dateToMicros(value));
  }

  if (typeof value === 'object') {
    return JSON.stringify(value);
  }

  return value;
}

/**
 * Convert a `BIN()` string (e.g. `'101'`) into the big-endian `Buffer`
 * MySQL expects for a `bit(N)` column, padded to `ceil(N / 8)` bytes.
 */
function bitToBuffer(binary: string, columnType: string): Buffer {
  if (!/^[01]+$/.test(binary)) {
    throw new ValidationError(`Invalid binary string for BIT column: "${binary}"`, {
      value: binary,
    });
  }
  const widthMatch = /bit\((\d+)\)/i.exec(columnType);
  const width = widthMatch ? Number(widthMatch[1]) : binary.length;
  const byteLength = Math.max(1, Math.ceil(Math.max(width, binary.length) / 8));
  const bits = BigInt(`0b${binary}`);
  const buffer = Buffer.alloc(byteLength);
  for (let i = 0; i < byteLength; i += 1) {
    buffer[byteLength - 1 - i] = Number((bits >> BigInt(8 * i)) & 0xffn);
  }
  return buffer;
}

/**
 * Bound parameters for the primary-key predicate, in `meta.primaryKey`
 * order, converted with each key column's encoding.
 */
export function primaryKeyParams(primaryKey: PrimaryKey, meta: TableMetadata): unknown[] {
  if (typeof primaryKey === 'object' && primaryKey !== null) {
    return meta.primaryKey.map((name) => {
      const value = primaryKey[name];
      if (value === undefined) {
        throw new ValidationError(`Missing primary key column "${name}" in record id`, {
          value: name,
        });
      }
      return toSqlParam(value, requireColumn(meta, name));
    });
  }
  const name = meta.primaryKey[0];
  if (name === undefined) {
    throw new ValidationError(`Table "${meta.schema}.${meta.table}" has no primary key`);
  }
  return [toSqlParam(primaryKey, requireColumn(meta, name))];
}

/** Primary-key parameters taken from a canonical row image. */
export function primaryKeyParamsFromState(state: RowImage, meta: TableMetadata): unknown[] {
  return meta.primaryKey.map((name) => {
    const value: ColumnValue | undefined = state[name];
    if (value === undefined) {
      throw new ValidationError(`Primary key column "${name}" missing from row image`, {
        value: name,
      });
    }
    return toSqlParam(value, requireColumn(meta, name));
  });
}

/**
 * Canonical read of the current row: serializes every column with the
 * exact expressions the capture trigger uses, so the result deep-equals
 * the stored `newState`/`previousState` JSON without JS normalization.
 *
 * Returns `null` when the row does not exist. With `forUpdate` the row
 * (or the gap where it would be) is locked until the transaction ends.
 */
export async function readCurrentState(
  executor: SqlExecutor,
  meta: TableMetadata,
  primaryKey: PrimaryKey,
  forUpdate: boolean,
): Promise<RowImage | null> {
  const result = await executor.execute<{ state: RowImage | null }>(
    buildStateReadSql(meta, forUpdate),
    primaryKeyParams(primaryKey, meta),
  );
  return result.rows[0]?.state ?? null;
}

/** Build the canonical `SELECT JSON_OBJECT(...)` row read. */
export function buildStateReadSql(meta: TableMetadata, forUpdate: boolean): string {
  assertIdentifier(meta.schema, 'schema name');
  assertIdentifier(meta.table, 'table name');
  if (meta.primaryKey.length === 0) {
    throw new ValidationError(`Table "${meta.schema}.${meta.table}" has no primary key`);
  }
  const parts = meta.columns.map(
    (column) => `${sqlStringLiteral(column.name)}, ${stateExpression(column)}`,
  );
  const where = meta.primaryKey
    .map((name) => {
      assertIdentifier(name, 'column name');
      return `\`${name}\` = ?`;
    })
    .join(' AND ');
  return (
    `SELECT JSON_OBJECT(${parts.join(', ')}) AS \`state\` ` +
    `FROM \`${meta.schema}\`.\`${meta.table}\` WHERE ${where}` +
    (forUpdate ? ' FOR UPDATE' : '')
  );
}

function tableRef(meta: TableMetadata): string {
  assertIdentifier(meta.schema, 'schema name');
  assertIdentifier(meta.table, 'table name');
  return `\`${meta.schema}\`.\`${meta.table}\``;
}

function buildUpdateStatement(
  meta: TableMetadata,
  target: RowImage,
  whereParams: unknown[],
): CompensatingStatement | null {
  const columns = meta.columns.filter(
    (column) => !column.isGenerated && target[column.name] !== undefined,
  );
  if (columns.length === 0) return null;
  const setSql = columns.map((column) => `\`${column.name}\` = ?`).join(', ');
  const where = meta.primaryKey.map((name) => `\`${name}\` = ?`).join(' AND ');
  const params = [
    ...columns.map((column) => toSqlParam(target[column.name], column)),
    ...whereParams,
  ];
  return { sql: `UPDATE ${tableRef(meta)} SET ${setSql} WHERE ${where}`, params };
}

/**
 * Build the compensating statement for a change, or `null` when there is
 * nothing to do (row already absent on a forced INSERT/UPDATE undo, etc.).
 *
 * - `INSERT`  → `DELETE` of the captured row
 * - `UPDATE`  → `UPDATE` restoring `previousState` (generated columns skipped)
 * - `DELETE`  → `INSERT` of `previousState`; with `force` and a row that
 *               exists again, an `UPDATE` converging it to `previousState`
 *
 * Under `force` the WHERE clause targets the *current* row image so the
 * action lands even when the primary key itself diverged; under `abort`
 * the current state equals `newState`, so both are the same row.
 */
export function buildCompensation(
  change: Change,
  meta: TableMetadata,
  currentState: RowImage | null,
  force: boolean,
): CompensatingStatement | null {
  const ref = tableRef(meta);

  if (change.operation === 'DELETE') {
    const target = change.previousState;
    if (target === null) return null;
    if (currentState === null) {
      const columns = meta.columns.filter((column) => !column.isGenerated);
      const names = columns.map((column) => `\`${column.name}\``).join(', ');
      const placeholders = columns.map(() => '?').join(', ');
      const params = columns.map((column) => toSqlParam(target[column.name] ?? null, column));
      return { sql: `INSERT INTO ${ref} (${names}) VALUES (${placeholders})`, params };
    }
    if (!force) return null; // conflict path throws before reaching here
    return buildUpdateStatement(meta, target, primaryKeyParamsFromState(currentState, meta));
  }

  if (currentState === null) return null; // forced undo: nothing to delete/update

  if (change.operation === 'INSERT') {
    const where = meta.primaryKey.map((name) => `\`${name}\` = ?`).join(' AND ');
    return {
      sql: `DELETE FROM ${ref} WHERE ${where}`,
      params: primaryKeyParamsFromState(currentState, meta),
    };
  }

  // UPDATE
  const target = change.previousState;
  if (target === null) return null;
  return buildUpdateStatement(meta, target, primaryKeyParamsFromState(currentState, meta));
}
