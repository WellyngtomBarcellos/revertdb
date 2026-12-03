import { RevertDBError } from './RevertDBError';

/**
 * Thrown when a referenced table does not exist in the database.
 */
export class TableNotFoundError extends RevertDBError {
  readonly code = 'E_TABLE_NOT_FOUND';

  /** Qualified name of the missing table (`schema.table`). */
  readonly table: string;

  constructor(table: string, options?: { cause?: unknown }) {
    super(`Table not found: ${table}`, options);
    this.table = table;
  }
}
