import { RevertDBError } from './RevertDBError';

/**
 * Thrown when the provided configuration is invalid or incomplete.
 */
export class ConfigurationError extends RevertDBError {
  readonly code = 'E_CONFIG';

  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
  }
}
