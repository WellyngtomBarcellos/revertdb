import type { Change, ChangeSet, PrimaryKey } from '../models/Change';
import type { SqlExecutor } from './DatabaseDriver';

/**
 * Filter for querying the change history.
 * All filters are optional and combined with AND when provided.
 * Results are ordered newest-first (`changed_at_us` descending).
 */
export interface HistoryQuery {
  /** Look up a single change by its unique id. */
  id?: string;
  /** Restrict to a single table (bare name or `schema.table`). */
  table?: string;
  /** Restrict to changes affecting a specific record. */
  recordId?: PrimaryKey;
  /** Inclusive lower bound for `timestamp`. */
  from?: Date;
  /** Inclusive upper bound for `timestamp`. */
  to?: Date;
  /** Restrict to changes made by a user/process identifier. */
  userId?: string;
  /** Restrict to changes belonging to a change set. */
  changesetId?: string;
  /** Only changes not yet reverted. */
  activeOnly?: boolean;
  /** Maximum number of rows (server-enforced). */
  limit?: number;
  /** Number of rows to skip (server-enforced). */
  offset?: number;
}

/**
 * Persistence contract for captured changes.
 * Implementations must guarantee durability (crash-safe writes) and
 * must not silently mutate stored changes.
 */
export interface HistoryRepository {
  /** Persist a single change. */
  save(change: Change): Promise<void>;
  /** Persist multiple changes atomically. */
  saveMany(changes: readonly Change[]): Promise<void>;
  /** Look up a change by its unique id. Returns `null` when absent. */
  findById(id: string): Promise<Change | null>;
  /**
   * Query changes matching the given filters (newest first by default).
   * `recordId` must be a full primary-key object; primitive ids are resolved
   * against the tracking registry by `HistoryManager` before reaching here.
   */
  find(query?: HistoryQuery): Promise<Change[]>;
  /** Most recent change, optionally restricted to a table. */
  findLast(table?: string): Promise<Change | null>;
  /** Mark a change as reverted at the given instant. */
  markReverted(id: string, at: Date): Promise<void>;
  /**
   * Register a change set and its ordered change ids. Pass `executor` to
   * persist inside an existing transaction (read-your-writes).
   */
  saveChangeSet(changeSet: ChangeSet, executor?: SqlExecutor): Promise<void>;
  /** Look up a change set by id. Returns `null` when absent. */
  findChangeSet(id: string): Promise<ChangeSet | null>;
}
