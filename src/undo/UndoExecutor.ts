import type { DatabaseDriver, TransactionContext } from '../contracts/DatabaseDriver';
import { ConflictError } from '../exceptions/ConflictError';
import { UndoNotFoundError } from '../exceptions/UndoNotFoundError';
import type { Change, RowImage } from '../models/Change';
import type { TableMetadata } from '../models/TableMetadata';
import { HISTORY_SCHEMA, HISTORY_TABLE } from '../tracking/ChangeCapture';
import { dateToMicros } from '../utils/time';
import { detectConflict } from './ConflictDetector';
import { alreadyRevertedConflict } from './preview';
import type { UndoConflict } from './types';
import {
  buildCompensation,
  isRetryableLockError,
  isTableMissing,
  readCurrentState,
} from './statements';

/** Maximum transaction attempts when MySQL kills us with a deadlock. */
const MAX_ATTEMPTS = 3;
/** Base backoff between deadlock retries (multiplied by attempt number). */
const RETRY_BASE_DELAY_MS = 25;

const CHANGES_REF = `\`${HISTORY_SCHEMA}\`.\`${HISTORY_TABLE}\``;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function tableMissingConflict(): UndoConflict {
  return {
    reason: 'TABLE_MISSING',
    message: 'Table no longer exists; the change cannot be compensated.',
    changedColumns: [],
  };
}

/** Conflict reasons `strategy: 'force'` is allowed to override. */
const FORCEABLE_REASONS = new Set(['ROW_MISSING', 'ROW_EXISTS', 'STATE_DIVERGED']);

/** One undo unit: the change to compensate plus its table metadata. */
export interface UndoEntry {
  change: Change;
  meta: TableMetadata;
}

/** Outcome of one entry inside {@link UndoExecutor.executeBatch}. */
export interface BatchEntryResult {
  /** Locked current row image read inside the transaction, or `null`. */
  state: RowImage | null;
  /** Whether the entry was skipped because it was already reverted. */
  skipped: boolean;
}

/**
 * How a batch reacts to a change that turns out to be already reverted:
 *
 * - `'throw'` — fail with `ConflictError(ALREADY_REVERTED)` (single undo);
 * - `'skip'` — leave it untouched and continue (change-set undo).
 */
export type BatchConflictMode = 'throw' | 'skip';

/** Structural contract so tests can substitute a stub executor. */
export interface BatchUndoExecutor {
  executeBatch(
    entries: readonly UndoEntry[],
    force: boolean,
    mode: BatchConflictMode,
  ): Promise<BatchEntryResult[]>;
}

/**
 * Runs undo transactions:
 *
 * 1. clear session context so compensation rows are not attributed to a
 *    stale `@revertdb_user` / `@revertdb_changeset_id`;
 * 2. per entry: lock the history row and re-check `reverted_at_us`
 *    (authoritative against concurrent undos of the same change);
 * 3. lock and read the current row with the capture-time expressions;
 * 4. detect conflicts (throwing {@link ConflictError} on `abort`);
 * 5. apply the compensating DML;
 * 6. mark both the compensation change produced by the trigger in this
 *    transaction and the original change as reverted.
 *
 * `execute()` wraps a single entry; `executeBatch()` runs every entry in
 * ONE transaction (all-or-nothing), retried on transient lock failures.
 */
export class UndoExecutor implements BatchUndoExecutor {
  constructor(private readonly driver: DatabaseDriver) {}

  /**
   * Execute the undo for `change`.
   * @returns the locked current row image read inside the transaction.
   * @throws {ConflictError} when a precondition fails.
   * @throws {UndoNotFoundError} when the history row disappears.
   */
  async execute(change: Change, meta: TableMetadata, force: boolean): Promise<RowImage | null> {
    const results = await this.executeBatch([{ change, meta }], force, 'throw');
    return results[0]?.state ?? null;
  }

  /**
   * Execute the undo for every entry in a single transaction.
   *
   * With `mode: 'skip'`, entries whose history row is already marked as
   * reverted are left untouched and reported via `skipped: true`; every
   * other conflict still aborts (rolling the whole batch back).
   *
   * @throws {ConflictError} when a precondition fails.
   * @throws {UndoNotFoundError} when a history row disappears.
   */
  async executeBatch(
    entries: readonly UndoEntry[],
    force: boolean,
    mode: BatchConflictMode,
  ): Promise<BatchEntryResult[]> {
    let lastError: unknown;
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
      try {
        return await this.driver.transaction((tx) =>
          this.runBatchInTransaction(tx, entries, force, mode),
        );
      } catch (error) {
        lastError = error;
        if (!isRetryableLockError(error) || attempt === MAX_ATTEMPTS) throw error;
        await sleep(RETRY_BASE_DELAY_MS * attempt);
      }
    }
    throw lastError;
  }

  private async runBatchInTransaction(
    tx: TransactionContext,
    entries: readonly UndoEntry[],
    force: boolean,
    mode: BatchConflictMode,
  ): Promise<BatchEntryResult[]> {
    await tx.query('SET @revertdb_user = NULL');
    await tx.query('SET @revertdb_changeset_id = NULL');

    const results: BatchEntryResult[] = [];
    for (const entry of entries) {
      results.push(await this.runEntry(tx, entry, force, mode));
    }
    return results;
  }

  private async runEntry(
    tx: TransactionContext,
    entry: UndoEntry,
    force: boolean,
    mode: BatchConflictMode,
  ): Promise<BatchEntryResult> {
    const { change, meta } = entry;

    // 1. Lock the history row and re-check that nobody reverted it yet.
    const lock = await tx.execute<{ reverted_at_us: string | number | null }>(
      `SELECT \`reverted_at_us\` FROM ${CHANGES_REF} WHERE \`id\` = ? FOR UPDATE`,
      [change.id],
    );
    const historyRow = lock.rows[0];
    if (historyRow === undefined) {
      throw new UndoNotFoundError(`Change "${change.id}" no longer exists`);
    }
    if (historyRow.reverted_at_us !== null) {
      if (mode === 'skip') return { state: null, skipped: true };
      throw new ConflictError(alreadyRevertedConflict());
    }

    // 2. Lock and read the current row with capture-time expressions.
    let currentState: RowImage | null;
    try {
      currentState = await readCurrentState(tx, meta, change.primaryKey, true);
    } catch (error) {
      if (isTableMissing(error)) throw new ConflictError(tableMissingConflict());
      throw error;
    }

    // 3. Detect conflicts; `force` only overrides row-state disagreements.
    const conflict = detectConflict({
      operation: change.operation,
      alreadyReverted: false,
      untracked: false,
      tableMissing: false,
      currentState,
      expectedState: change.newState,
    });
    if (conflict !== null && !(force && FORCEABLE_REASONS.has(conflict.reason))) {
      throw new ConflictError(conflict);
    }

    // 4. Server-side marker so the compensation change written by the
    //    trigger below is identified unambiguously (same connection,
    //    same table, not older than this transaction).
    const marker = await tx.execute<{ us: string | number }>(
      'SELECT ROUND(UNIX_TIMESTAMP(NOW(6)) * 1000000) AS `us`',
    );
    const startedAtUs = Number(marker.rows[0]?.us ?? 0);

    const statement = buildCompensation(change, meta, currentState, force);
    if (statement !== null) {
      await tx.execute(statement.sql, statement.params);
    }

    // 5. Bookkeeping, all inside the same transaction.
    const revertedAtUs = dateToMicros(new Date());
    await tx.execute(
      `UPDATE ${CHANGES_REF} SET \`reverted_at_us\` = ? ` +
        'WHERE `schema_name` = ? AND `table_name` = ? AND `connection_id` = CONNECTION_ID() ' +
        'AND `changed_at_us` >= ? AND `reverted_at_us` IS NULL',
      [revertedAtUs, change.schema, change.table, startedAtUs],
    );
    await tx.execute(
      `UPDATE ${CHANGES_REF} SET \`reverted_at_us\` = ? ` +
        'WHERE `id` = ? AND `reverted_at_us` IS NULL',
      [revertedAtUs, change.id],
    );

    return { state: currentState, skipped: false };
  }
}
