import type { HistoryQuery } from '../contracts/HistoryRepository';
import type { DatabaseDriver } from '../contracts/DatabaseDriver';
import { ConflictError } from '../exceptions/ConflictError';
import { UndoNotFoundError } from '../exceptions/UndoNotFoundError';
import { ValidationError } from '../exceptions/ValidationError';
import type { Change, RowImage } from '../models/Change';
import { detectConflict } from './ConflictDetector';
import type { RegistryReader } from '../history/HistoryManager';
import { buildPreview } from './preview';
import { isTableMissing, readCurrentState } from './statements';
import { UndoExecutor } from './UndoExecutor';
import type { UndoOptions, UndoPreview } from './types';

/** Minimal change-history surface used by the undo engine. */
export interface UndoChangeReader {
  findById(id: string): Promise<Change | null>;
  find(query?: HistoryQuery): Promise<Change[]>;
}

/**
 * Public undo API: analyzes changes (`preview`) and reverts them
 * transactionally (`undo`, `undoLast`) with conflict detection.
 */
export class UndoManager {
  private readonly executor: UndoExecutor;

  constructor(
    private readonly changes: UndoChangeReader,
    private readonly registry: RegistryReader,
    private readonly driver: DatabaseDriver,
  ) {
    this.executor = new UndoExecutor(driver);
  }

  /**
   * Analyze a change without mutating anything: current row state,
   * projected post-undo state, and any conflict that would block `undo()`.
   *
   * @throws {UndoNotFoundError} when the change id does not exist.
   */
  async preview(id: string): Promise<UndoPreview> {
    const change = await this.requireChange(id);
    const meta = await this.registry.getRegistered(change.schema, change.table);

    if (meta === null) {
      const conflict = detectConflict({
        operation: change.operation,
        alreadyReverted: change.revertedAt !== null,
        untracked: true,
        tableMissing: false,
        currentState: null,
        expectedState: change.newState,
      });
      return buildPreview(change, null, conflict);
    }

    let currentState: RowImage | null = null;
    let tableMissing = false;
    try {
      currentState = await readCurrentState(this.driver, meta, change.primaryKey, false);
    } catch (error) {
      if (!isTableMissing(error)) throw error;
      tableMissing = true;
    }

    const conflict = detectConflict({
      operation: change.operation,
      alreadyReverted: change.revertedAt !== null,
      untracked: false,
      tableMissing,
      currentState,
      expectedState: change.newState,
    });
    return buildPreview(change, currentState, conflict);
  }

  /**
   * Revert a single change atomically.
   *
   * On success the change (and the compensation change recorded by the
   * trigger in the same transaction) are marked as reverted. On conflict
   * nothing is mutated and {@link ConflictError} is thrown.
   *
   * @throws {UndoNotFoundError} when the change id does not exist.
   * @throws {ConflictError} when the row state does not allow a safe undo.
   */
  async undo(id: string, options: UndoOptions = {}): Promise<UndoPreview> {
    const change = await this.requireChange(id);
    const meta = await this.registry.getRegistered(change.schema, change.table);
    const force = options.strategy === 'force';

    if (meta === null) {
      const conflict = detectConflict({
        operation: change.operation,
        alreadyReverted: change.revertedAt !== null,
        untracked: true,
        tableMissing: false,
        currentState: null,
        expectedState: change.newState,
      });
      // detectConflict always reports a conflict for untracked tables.
      throw new ConflictError(
        conflict ?? {
          reason: 'UNTRACKED_TABLE',
          message: 'Table is no longer tracked; registry metadata is required to undo.',
          changedColumns: [],
        },
      );
    }

    const currentState = await this.executor.execute(change, meta, force);
    return buildPreview(change, currentState, null, { undone: true });
  }

  /**
   * Undo the most recent change that has not been reverted yet.
   *
   * @throws {UndoNotFoundError} when there is no active change.
   */
  async undoLast(options: UndoOptions = {}): Promise<UndoPreview> {
    const [latest] = await this.changes.find({ activeOnly: true, limit: 1 });
    if (latest === undefined) {
      throw new UndoNotFoundError('No active change to undo');
    }
    return this.undo(latest.id, options);
  }

  private async requireChange(id: string): Promise<Change> {
    if (typeof id !== 'string' || id.length === 0) {
      throw new ValidationError('Change id must be a non-empty string', { value: String(id) });
    }
    const change = await this.changes.findById(id);
    if (change === null) {
      throw new UndoNotFoundError(`Change "${id}" not found`);
    }
    return change;
  }
}
