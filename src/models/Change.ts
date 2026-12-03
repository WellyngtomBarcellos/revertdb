/**
 * Kind of DML operation captured by RevertDB.
 */
export type ChangeOperation = 'INSERT' | 'UPDATE' | 'DELETE';

/**
 * A single column value captured from a row image (before or after state).
 * Values are already normalized to JSON-safe representations by the driver layer.
 */
export type ColumnValue =
  string | number | boolean | null | Date | ColumnValue[] | { [key: string]: ColumnValue };

/**
 * Row image: column name to value. `null` when the row did not exist
 * (e.g. `previousState` of an INSERT).
 */
export type RowImage = Record<string, ColumnValue>;

/**
 * Primary key of a tracked record. Supports single-column keys
 * (string | number) and composite keys (object keyed by column name).
 */
export type PrimaryKey = string | number | Record<string, string | number>;

/**
 * Immutable record of a single captured database operation.
 */
export interface Change {
  /** Unique identifier of this operation (MySQL `UUID()` — RFC 4122 v1). */
  id: string;
  /** Identifier of the ChangeSet this operation belongs to, if any. */
  changesetId: string | null;
  /** Schema the origin table belongs to. */
  schema: string;
  /** Bare name of the origin table (without schema). */
  table: string;
  /** Primary key of the affected record. */
  primaryKey: PrimaryKey;
  /** Type of DML operation. */
  operation: ChangeOperation;
  /** Row state before the operation. `null` for INSERT. */
  previousState: RowImage | null;
  /** Row state after the operation. `null` for DELETE. */
  newState: RowImage | null;
  /** When the operation was captured (UTC). */
  timestamp: Date;
  /** User/process identifier when available (MySQL user or app-provided context). */
  userId: string | null;
  /** MySQL connection id of the process that performed the operation, when known. */
  connectionId: number | null;
  /** When this change was reverted, or `null` if still active. */
  revertedAt: Date | null;
}

/**
 * A logical group of changes that can be reverted together as a unit.
 */
export interface ChangeSet {
  /** Unique identifier of the change set. */
  id: string;
  /** Optional human-readable label. */
  label: string | null;
  /** When the change set was created (UTC). */
  createdAt: Date;
  /** Ordered list of change ids belonging to this set (capture order). */
  changeIds: string[];
}
