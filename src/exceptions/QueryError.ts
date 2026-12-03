import { RevertDBError } from './RevertDBError';

/**
 * Thrown when a query fails at the driver level.
 */
export class QueryError extends RevertDBError {
  readonly code = 'E_QUERY';

  /** MySQL server error code, when available. */
  readonly errno: number | undefined;

  constructor(message: string, options?: { cause?: unknown; errno?: number }) {
    super(message, options);
    this.errno = options?.errno;
  }
}
