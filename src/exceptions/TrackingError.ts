import { RevertDBError } from './RevertDBError';

/**
 * Thrown when installing or removing change tracking fails
 * (e.g. table without primary key, trigger creation failure).
 */
export class TrackingError extends RevertDBError {
  readonly code = 'E_TRACKING';

  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
  }
}
