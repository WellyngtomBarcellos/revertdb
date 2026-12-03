import type { ColumnMetadata } from '../models/TableMetadata';

/**
 * How a column value is represented inside the JSON row images stored in
 * history. The same rules are applied by the trigger (capture side) and by
 * the undo engine (comparison side), so both always agree.
 */
export type StateEncoding = 'raw' | 'base64' | 'bit' | 'decimal-string';

const BASE64_DATA_TYPES = new Set([
  'blob',
  'tinyblob',
  'mediumblob',
  'longblob',
  'binary',
  'varbinary',
  'geometry',
  'point',
  'linestring',
  'polygon',
  'multipoint',
  'multilinestring',
  'multipolygon',
  'geometrycollection',
]);

/**
 * Derive the JSON state encoding for a column from its data type.
 *
 * - `base64`        — binary payloads (BLOB/BINARY/GEOMETRY) are not JSON-safe.
 * - `bit`           — BIT columns come back from the driver as Buffers;
 *                     `BIN()` stores the readable 0/1 string instead.
 * - `decimal-string`— MySQL JSON converts DECIMAL to double (precision loss);
 *                     `CAST(... AS CHAR)` keeps the exact decimal text, which
 *                     matches how mysql2 reads DECIMAL columns back.
 * - `raw`           — everything else (numbers, strings, dates, JSON, ...).
 */
export function deriveEncoding(dataType: string): StateEncoding {
  const type = dataType.toLowerCase();
  if (type === 'bit') return 'bit';
  if (type === 'decimal' || type === 'numeric') return 'decimal-string';
  if (BASE64_DATA_TYPES.has(type)) return 'base64';
  return 'raw';
}

/**
 * Build the SQL expression that serializes one column into the JSON row
 * image, according to {@link deriveEncoding}.
 *
 * Pass `row` (`'NEW'` / `'OLD'`) inside triggers; omit it to reference a
 * plain column of a normal SELECT — the undo engine reads the current row
 * with the exact same expressions the trigger used at capture time, so
 * both sides always produce identical JSON.
 *
 * NULL inputs propagate to JSON null for every encoding
 * (TO_BASE64/BIN/CAST of NULL are all NULL).
 */
export function stateExpression(column: ColumnMetadata, row?: 'NEW' | 'OLD'): string {
  const ref = row === undefined ? `\`${column.name}\`` : `${row}.\`${column.name}\``;
  switch (deriveEncoding(column.dataType)) {
    case 'base64':
      return `TO_BASE64(${ref})`;
    case 'bit':
      return `BIN(${ref})`;
    case 'decimal-string':
      return `CAST(${ref} AS CHAR)`;
    default:
      return ref;
  }
}
