import { isDeepStrictEqual } from 'node:util';

import type { ChangeOperation, RowImage } from '../models/Change';
import type { ConflictReason, UndoConflict } from './types';

/** Everything the detector needs to decide whether an undo is safe. */
export interface ConflictDetectionInput {
  /** Captured operation being undone. */
  operation: ChangeOperation;
  /** Whether the change has already been marked as reverted. */
  alreadyReverted: boolean;
  /** Whether registry metadata for the origin table is available. */
  untracked: boolean;
  /** Whether the origin table no longer exists. */
  tableMissing: boolean;
  /** Current row image (capture-time expressions), or `null` if absent. */
  currentState: RowImage | null;
  /**
   * Row image the operation produced (`newState`). For INSERT/UPDATE the
   * current row must still equal it before compensating.
   */
  expectedState: RowImage | null;
}

function conflict(
  reason: ConflictReason,
  message: string,
  changedColumns: string[] = [],
): UndoConflict {
  return { reason, message, changedColumns };
}

/**
 * Columns of `expected` whose value in `current` differs. Columns added to
 * the table after the change was captured are ignored: the compensating
 * action never touches them, so they cannot make an undo unsafe.
 */
export function diffColumns(expected: RowImage, current: RowImage): string[] {
  const changed: string[] = [];
  for (const [name, value] of Object.entries(expected)) {
    if (!isDeepStrictEqual(current[name], value)) changed.push(name);
  }
  return changed;
}

/**
 * Pure conflict detection for the undo engine.
 *
 * Precedence: already-reverted → untracked → table missing → per-operation
 * row checks. Returns `null` when the undo is safe to perform.
 */
export function detectConflict(input: ConflictDetectionInput): UndoConflict | null {
  const { operation, currentState, expectedState } = input;

  if (input.alreadyReverted) {
    return conflict('ALREADY_REVERTED', `Change was already reverted; undo is a no-op.`);
  }
  if (input.untracked) {
    return conflict(
      'UNTRACKED_TABLE',
      'Table is no longer tracked; registry metadata is required to undo. Track it again first.',
    );
  }
  if (input.tableMissing) {
    return conflict('TABLE_MISSING', 'Table no longer exists; the change cannot be compensated.');
  }

  if (operation === 'DELETE') {
    if (currentState !== null) {
      return conflict(
        'ROW_EXISTS',
        'The deleted row exists again; undoing the DELETE would overwrite it.',
      );
    }
    return null;
  }

  // INSERT / UPDATE compensations require the row to still hold `newState`.
  if (currentState === null) {
    return conflict('ROW_MISSING', `The row affected by this ${operation} no longer exists.`);
  }
  if (expectedState === null) {
    // Defensive: capture always stores newState for INSERT/UPDATE.
    return null;
  }
  const changedColumns = diffColumns(expectedState, currentState);
  if (changedColumns.length > 0) {
    return conflict(
      'STATE_DIVERGED',
      `The row was modified after this ${operation}; undoing it would discard ` +
        `newer values (${changedColumns.join(', ')}).`,
      changedColumns,
    );
  }
  return null;
}
