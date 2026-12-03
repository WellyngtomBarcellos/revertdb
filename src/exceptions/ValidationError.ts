import { RevertDBError } from './RevertDBError';

/**
 * Thrown when a SQL identifier (table, column, schema...) fails validation.
 * Guards against SQL injection through dynamic identifiers.
 */
export class ValidationError extends RevertDBError {
  readonly code = 'E_VALIDATION';

  /** The offending value, when safe to expose. */
  readonly value: string | undefined;

  constructor(message: string, options?: { cause?: unknown; value?: string }) {
    super(message, options);
    this.value = options?.value;
  }
}
