import { randomUUID } from 'node:crypto';

import type { DatabaseDriver, SqlExecutor, TransactionContext } from '../contracts/DatabaseDriver';
import type { HistoryQuery } from '../contracts/HistoryRepository';
import { ConflictError } from '../exceptions/ConflictError';
import { UndoNotFoundError } from '../exceptions/UndoNotFoundError';
import { ValidationError } from '../exceptions/ValidationError';
import type { RegistryReader } from '../history/HistoryManager';
import type { Change, ChangeSet, RowImage } from '../models/Change';
import type { FkRelation } from '../models/FkRelation';
import { HISTORY_SCHEMA, HISTORY_TABLE } from '../tracking/ChangeCapture';
import { orderChangesForUndo } from './changeSetOrder';
import { alreadyRevertedConflict, buildPreview } from './preview';
import { isTableMissing, readCurrentState } from './statements';
import type {
  BatchConflictMode,
  BatchEntryResult,
  BatchUndoExecutor,
  UndoEntry,
} from './UndoExecutor';
import { UndoExecutor } from './UndoExecutor';
import type { UndoOptions, UndoPreview } from './types';

/** Page size when collecting a change set's change ids. */
const CHANGE_ID_PAGE_SIZE = 1000;

/** Maximum accepted change-set label length (`changesets.label` column). */
const MAX_LABEL_LENGTH = 255;

/** History surface the manager needs (satisfied by `MySQLHistoryRepository`). */
export interface ChangeSetHistory {
  find(query?: HistoryQuery): Promise<Change[]>;
  findChangeSet(id: string): Promise<ChangeSet | null>;
  saveChangeSet(changeSet: ChangeSet, executor?: SqlExecutor): Promise<void>;
}

/** Foreign-key surface the manager needs (satisfied by the MySQL inspector). */
export interface ForeignKeySource {
  relationsWithin(tables: readonly { schema: string; table: string }[]): Promise<FkRelation[]>;
}

/**
 * Phase 4 API: group captured changes into change sets (`runChangeSet`)
 * and revert them as one atomic unit (`undoChangeSet`).
 */
export class ChangeSetManager {
  private readonly executor: BatchUndoExecutor;

  constructor(
    private readonly history: ChangeSetHistory,
    private readonly registry: RegistryReader,
    private readonly driver: DatabaseDriver,
    private readonly foreignKeys: ForeignKeySource,
    executor?: BatchUndoExecutor,
  ) {
    this.executor = executor ?? new UndoExecutor(driver);
  }

  /**
   * Run `fn` inside one transaction with `@revertdb_changeset_id` bound to
   * a fresh change-set id, so every trigger-captured change produced by
   * `fn` is tagged with it. On success the change set (change ids in
   * capture order) is persisted inside the same transaction; on error
   * everything — DML, captured changes, change set — rolls back.
   *
   * The session variable is always cleared before the connection returns
   * to the pool, including the error path.
   *
   * Limitation: DML issued through the pool instead of `tx` cannot join
   * the change set (it runs on a different connection) and may commit
   * while `fn` later rolls back.
   *
   * @throws {ValidationError} when `label` or `fn` are invalid.
   */
  async runChangeSet(
    label: string | null,
    fn: (tx: TransactionContext) => Promise<void>,
  ): Promise<ChangeSet> {
    if (typeof fn !== 'function') {
      throw new ValidationError('runChangeSet requires a callback function', {
        value: typeof fn,
      });
    }
    if (label !== null && typeof label !== 'string') {
      throw new ValidationError('ChangeSet label must be a string or null', {
        value: String(label),
      });
    }
    if (typeof label === 'string' && label.length > MAX_LABEL_LENGTH) {
      throw new ValidationError(`ChangeSet label must be at most ${MAX_LABEL_LENGTH} characters`, {
        value: String(label.length),
      });
    }

    const id = randomUUID();
    const createdAt = new Date();

    return this.driver.transaction(async (tx) => {
      await tx.execute('SET @revertdb_changeset_id = ?', [id]);
      try {
        await fn(tx);
        const changeIds = await this.collectChangeIds(tx, id);
        const changeSet: ChangeSet = { id, label, createdAt, changeIds };
        await this.history.saveChangeSet(changeSet, tx);
        return changeSet;
      } finally {
        // Session variables are not transactional: always clear the tag so
        // the pooled connection cannot attribute later DML to this set.
        await tx.execute('SET @revertdb_changeset_id = NULL').catch(() => undefined);
      }
    });
  }

  /**
   * Revert every change of a change set atomically: changes are loaded
   * newest-first, reordered so foreign keys hold after each compensating
   * statement, then undone in ONE transaction (all-or-nothing). Changes
   * already reverted (individually or by a previous attempt) are skipped,
   * so a partially-applied set can be resumed by calling this again.
   *
   * @returns one {@link UndoPreview} per change of the set, newest first.
   * @throws {UndoNotFoundError} when the change set does not exist or has
   *   no active changes left.
   * @throws {ConflictError} when a table is untracked or a row state does
   *   not allow a safe undo — nothing is mutated then.
   */
  async undoChangeSet(id: string, options: UndoOptions = {}): Promise<UndoPreview[]> {
    if (typeof id !== 'string' || id.length === 0) {
      throw new ValidationError('ChangeSet id must be a non-empty string', { value: String(id) });
    }
    const changeSet = await this.history.findChangeSet(id);
    if (changeSet === null) {
      throw new UndoNotFoundError(`ChangeSet "${id}" not found`);
    }

    const changes = await this.loadChanges(id);
    if (changes.length === 0) {
      throw new UndoNotFoundError(`ChangeSet "${id}" contains no changes`);
    }

    const force = options.strategy === 'force';
    const entries: UndoEntry[] = [];
    for (const change of changes) {
      if (change.revertedAt !== null) continue;
      const meta = await this.registry.getRegistered(change.schema, change.table);
      if (meta === null) {
        throw new ConflictError({
          reason: 'UNTRACKED_TABLE',
          message:
            `Table "${change.schema}.${change.table}" is no longer tracked; ` +
            'registry metadata is required to undo. Track it again first.',
          changedColumns: [],
        });
      }
      entries.push({ change, meta });
    }
    if (entries.length === 0) {
      throw new UndoNotFoundError(`ChangeSet "${id}" has no active changes to undo`);
    }

    // FK-aware order: base = newest first; dependencies only between rows
    // that actually reference each other (self-references included).
    const tablesByKey = new Map<string, { schema: string; table: string }>();
    for (const entry of entries) {
      const { schema, table } = entry.change;
      if (!tablesByKey.has(`${schema}.${table}`))
        tablesByKey.set(`${schema}.${table}`, { schema, table });
    }
    const relations = await this.foreignKeys.relationsWithin([...tablesByKey.values()]);
    const entryById = new Map(entries.map((entry) => [entry.change.id, entry]));
    const orderedChanges = orderChangesForUndo(
      entries.map((entry) => entry.change),
      relations,
    );
    const orderedEntries = orderedChanges.map((change) => entryById.get(change.id) as UndoEntry);

    const mode: BatchConflictMode = 'skip';
    const results = await this.executor.executeBatch(orderedEntries, force, mode);
    const resultById = new Map<string, BatchEntryResult>(
      orderedEntries.map((entry, index) => [entry.change.id, results[index]!]),
    );

    // One preview per change of the set, newest first (repository order).
    const previews: UndoPreview[] = [];
    for (const change of changes) {
      if (change.revertedAt !== null) {
        previews.push(buildPreview(change, await this.safeRead(change), alreadyRevertedConflict()));
        continue;
      }
      const result = resultById.get(change.id)!;
      if (result.skipped) {
        previews.push(buildPreview(change, await this.safeRead(change), alreadyRevertedConflict()));
        continue;
      }
      previews.push(buildPreview(change, result.state, null, { undone: true }));
    }
    return previews;
  }

  /** Read a change's row image without locking; `null` when unavailable. */
  private async safeRead(change: Change): Promise<RowImage | null> {
    try {
      const meta = await this.registry.getRegistered(change.schema, change.table);
      if (meta === null) return null;
      return await readCurrentState(this.driver, meta, change.primaryKey, false);
    } catch (error) {
      if (isTableMissing(error)) return null;
      throw error;
    }
  }

  /** All change ids of a set in capture order (ascending), paginated. */
  private async collectChangeIds(tx: TransactionContext, changesetId: string): Promise<string[]> {
    const ids: string[] = [];
    let offset = 0;
    for (;;) {
      const page = await tx.execute<{ id: string }>(
        `SELECT \`id\` FROM \`${HISTORY_SCHEMA}\`.\`${HISTORY_TABLE}\` ` +
          'WHERE `changeset_id` = ? ORDER BY `changed_at_us`, `id` LIMIT ? OFFSET ?',
        [changesetId, CHANGE_ID_PAGE_SIZE, offset],
      );
      for (const row of page.rows) ids.push(row.id);
      if (page.rows.length < CHANGE_ID_PAGE_SIZE) break;
      offset += CHANGE_ID_PAGE_SIZE;
    }
    return ids;
  }

  /** All changes of a set, newest first (repository order), paginated. */
  private async loadChanges(changesetId: string): Promise<Change[]> {
    const changes: Change[] = [];
    let offset = 0;
    for (;;) {
      const page = await this.history.find({
        changesetId,
        limit: CHANGE_ID_PAGE_SIZE,
        offset,
      });
      changes.push(...page);
      if (page.length < CHANGE_ID_PAGE_SIZE) break;
      offset += CHANGE_ID_PAGE_SIZE;
    }
    return changes;
  }
}
