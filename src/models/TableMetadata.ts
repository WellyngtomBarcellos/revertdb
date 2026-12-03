/**
 * Column metadata captured from `information_schema` for a tracked table.
 */
export interface ColumnMetadata {
  /** Column name (validated identifier). */
  name: string;
  /** Lowercase `DATA_TYPE` (e.g. `varchar`, `longblob`, `decimal`). */
  dataType: string;
  /** Full `COLUMN_TYPE` (e.g. `decimal(12,2)`, `varchar(100)`). */
  columnType: string;
  /** Whether the column accepts NULL. */
  isNullable: boolean;
  /** Whether the column is generated (virtual/stored). */
  isGenerated: boolean;
  /** Whether the column is AUTO_INCREMENT. */
  isAutoIncrement: boolean;
}

/**
 * Structural metadata of a tracked table, produced by the inspector and
 * persisted in the tracking registry for later use by undo logic.
 */
export interface TableMetadata {
  /** Schema (database) that owns the table. */
  schema: string;
  /** Bare table name. */
  table: string;
  /** Columns in `ORDINAL_POSITION` order. */
  columns: ColumnMetadata[];
  /** Primary key column names in index order (composite keys supported). */
  primaryKey: string[];
}

/**
 * Lightweight reference returned when listing tracked tables.
 */
export interface TrackedTableRef {
  schema: string;
  table: string;
}
