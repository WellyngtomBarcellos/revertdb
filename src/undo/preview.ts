import type { Change, ChangeOperation, RowImage } from '../models/Change';
import type { CompensatingAction, UndoConflict, UndoPreview } from './types';

/** Compensating DML that undoing `operation` will apply. */
export function compensatingActionFor(operation: ChangeOperation): CompensatingAction {
  switch (operation) {
    case 'INSERT':
      return 'DELETE';
    case 'UPDATE':
      return 'UPDATE';
    case 'DELETE':
      return 'INSERT';
  }
}

/** Row image the row would hold after a successful undo. */
export function projectedState(change: Change): RowImage | null {
  return change.operation === 'INSERT' ? null : change.previousState;
}

/**
 * Assemble the public {@link UndoPreview} for a change.
 *
 * @param options.undone mark the change as just reverted (`canUndo: false`
 *   without a conflict).
 */
export function buildPreview(
  change: Change,
  currentState: RowImage | null,
  conflict: UndoConflict | null,
  options: { undone?: boolean } = {},
): UndoPreview {
  return {
    change,
    compensatingAction: compensatingActionFor(change.operation),
    canUndo: options.undone === true ? false : conflict === null,
    conflict,
    currentState,
    stateAfterUndo: projectedState(change),
  };
}

/** Canonical conflict for a change that has already been reverted. */
export function alreadyRevertedConflict(): UndoConflict {
  return {
    reason: 'ALREADY_REVERTED',
    message: 'Change was already reverted; undo is a no-op.',
    changedColumns: [],
  };
}
