import type { UndoConflict } from '../undo/types';
import { RevertDBError } from './RevertDBError';

/**
 * Thrown when a change cannot be safely undone. The row may have been
 * modified or removed after the captured operation (or the change was
 * already reverted). The offending {@link UndoConflict} is attached so
 * callers can inspect the reason without parsing the message.
 *
 * Nothing is mutated when this is thrown: the undo transaction rolls back.
 */
export class ConflictError extends RevertDBError {
  readonly code = 'E_CONFLICT';

  readonly conflict: UndoConflict;

  constructor(conflict: UndoConflict) {
    super(conflict.message);
    this.conflict = conflict;
  }
}
