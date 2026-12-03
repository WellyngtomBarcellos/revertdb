import { RevertDBError } from './RevertDBError';

/**
 * Thrown when connecting to (or disconnecting from) the database fails.
 */
export class ConnectionError extends RevertDBError {
  readonly code = 'E_CONNECTION';

  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
  }
}
