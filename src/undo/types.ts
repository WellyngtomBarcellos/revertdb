import type { Change, RowImage } from '../models/Change';

/** How a conflicted undo should be handled. */
export type UndoStrategy =
  /**
   * Default. Refuse to touch the row when the captured state no longer
   * matches the database and throw {@link ConflictError}.
   */
  | 'abort'
  /**
   * Explicitly force the compensating action onto the current row
   * (re-INSERT missing rows, DELETE/UPDATE diverged rows). Never applied
   * unless the caller opts in.
   */
  | 'force';

/** Options accepted by `undo()` and `undoLast()`. */
export interface UndoOptions {
  /** Conflict strategy. Defaults to `'abort'`. */
  strategy?: UndoStrategy;
}

/** Machine-readable reason a change cannot be undone. */
export type ConflictReason =
  /** The change was already reverted by a previous `undo()`. */
  | 'ALREADY_REVERTED'
  /** The table no longer exists (dropped after the change was captured). */
  | 'TABLE_MISSING'
  /** The table is no longer tracked; registry metadata is required to undo. */
  | 'UNTRACKED_TABLE'
  /** The affected row is gone (expected for undoing INSERT/UPDATE). */
  | 'ROW_MISSING'
  /** The row exists again (expected when undoing a DELETE). */
  | 'ROW_EXISTS'
  /** The row was modified after the captured operation. */
  | 'STATE_DIVERGED';

/** Details of a failed undo precondition. */
export interface UndoConflict {
  /** Stable machine-readable reason. */
  reason: ConflictReason;
  /** Human-readable explanation. */
  message: string;
  /**
   * Columns whose current value differs from the captured one
   * (`STATE_DIVERGED` only; empty otherwise).
   */
  changedColumns: string[];
}

/** Compensating DML that `undo()` will apply for a given operation. */
export type CompensatingAction = 'INSERT' | 'UPDATE' | 'DELETE';

/**
 * Result of analyzing a change: what `undo()` would do, whether it is
 * safe, and the current/projected row states.
 */
export interface UndoPreview {
  /** The change being analyzed. */
  change: Change;
  /** DML that `undo()` would execute to compensate the operation. */
  compensatingAction: CompensatingAction;
  /** Whether `undo()` would succeed right now. */
  canUndo: boolean;
  /** Conflict preventing the undo, or `null` when it is safe. */
  conflict: UndoConflict | null;
  /**
   * Current row image read with the capture-time expressions, or `null`
   * when the row (or table) does not exist / the table is untracked.
   */
  currentState: RowImage | null;
  /**
   * Row image the row would have after a successful undo:
   * `previousState` for UPDATE/DELETE compensations, `null` for the
   * DELETE that compensates an INSERT.
   */
  stateAfterUndo: RowImage | null;
}
