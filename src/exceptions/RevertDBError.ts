/**
 * Base class for every error thrown by RevertDB.
 * Allows consumers to catch library errors without relying on message parsing.
 */
export abstract class RevertDBError extends Error {
  /** Stable, machine-readable error code (e.g. `E_VALIDATION`). */
  abstract readonly code: string;

  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = new.target.name;
  }
}
