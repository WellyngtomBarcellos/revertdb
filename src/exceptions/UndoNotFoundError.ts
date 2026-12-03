import { RevertDBError } from './RevertDBError';

/**
 * Thrown when a change id does not exist, or when `undoLast()` is called
 * but there is no active (not-yet-reverted) change to undo.
 */
export class UndoNotFoundError extends RevertDBError {
  readonly code = 'E_UNDO_NOT_FOUND';

  constructor(message: string) {
    super(message);
  }
}
