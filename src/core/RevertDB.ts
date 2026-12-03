import type { TrackOptions } from '../contracts/ChangeTracker';
import type { DatabaseDriver, TransactionContext } from '../contracts/DatabaseDriver';
import type { HistoryQuery } from '../contracts/HistoryRepository';
import { ConfigurationError } from '../exceptions/ConfigurationError';
import { MySQLDriver } from '../drivers/mysql/MySQLDriver';
import type { MySQLConnectionOptions } from '../drivers/mysql/connectionOptions';
import { MySQLForeignKeyInspector } from '../drivers/mysql/MySQLForeignKeyInspector';
import { MySQLInspector } from '../drivers/mysql/MySQLInspector';
import { MySQLTriggerManager } from '../drivers/mysql/MySQLTriggerManager';
import type { Change, ChangeSet } from '../models/Change';
import type { TrackedTableRef } from '../models/TableMetadata';
import { ChangeManager } from './ChangeManager';
import { HistoryManager } from '../history/HistoryManager';
import { MySQLHistoryRepository } from '../history/HistoryRepository';
import { ChangeRecorder } from '../tracking/ChangeRecorder';
import { ChangeSetManager } from '../undo/ChangeSetManager';
import { UndoManager } from '../undo/UndoManager';
import type { UndoOptions, UndoPreview } from '../undo/types';

/**
 * Public configuration of a RevertDB instance.
 */
export interface RevertDBConfig {
  /** Database engine. Phase 1–4 support `'mysql'`. */
  driver: 'mysql';
  /** Engine-specific connection settings. */
  connection: MySQLConnectionOptions;
}

function validateConfig(config: RevertDBConfig): void {
  if (config === null || typeof config !== 'object') {
    throw new ConfigurationError('RevertDB config must be an object');
  }
  if (config.driver !== 'mysql') {
    throw new ConfigurationError(
      `Unsupported driver: ${JSON.stringify(config.driver)}. Supported drivers: "mysql"`,
    );
  }
  if (config.connection === null || typeof config.connection !== 'object') {
    throw new ConfigurationError('"connection" options are required');
  }
}

/**
 * Entry point of the library.
 *
 * ```ts
 * const revert = new RevertDB({
 *   driver: 'mysql',
 *   connection: { host: 'localhost', user: 'root', password: 'secret', database: 'app' },
 * });
 * await revert.connect();
 * await revert.track({ tables: ['users', 'posts'] });
 * const changes = await revert.history({ table: 'users', recordId: 10 });
 * await revert.disconnect();
 * ```
 */
export class RevertDB {
  private readonly driver: DatabaseDriver;
  private readonly changeManager: ChangeManager;
  private readonly historyManager: HistoryManager;
  private readonly historyRepository: MySQLHistoryRepository;
  private readonly undoManager: UndoManager;
  private readonly changeSetManager: ChangeSetManager;
  private connected = false;

  constructor(config: RevertDBConfig) {
    validateConfig(config);
    this.driver = new MySQLDriver(config.connection);

    const defaultSchema = config.connection.database;
    const inspector = new MySQLInspector(this.driver);
    const triggerManager = new MySQLTriggerManager(this.driver, inspector);
    const recorder = new ChangeRecorder(this.driver);
    this.changeManager = new ChangeManager({
      triggerManager,
      recorder,
      defaultSchema,
    });
    this.historyRepository = new MySQLHistoryRepository(this.driver);
    this.historyManager = new HistoryManager(this.historyRepository, recorder, defaultSchema);
    this.undoManager = new UndoManager(this.historyRepository, recorder, this.driver);
    this.changeSetManager = new ChangeSetManager(
      this.historyRepository,
      recorder,
      this.driver,
      new MySQLForeignKeyInspector(this.driver),
    );
  }

  /** Open the database connection and verify it with a ping. */
  async connect(): Promise<void> {
    if (this.connected) return;
    await this.driver.connect();
    this.connected = true;
  }

  /** Close the database connection. Safe to call multiple times. */
  async disconnect(): Promise<void> {
    if (!this.connected) return;
    await this.driver.disconnect();
    this.connected = false;
  }

  /** Whether RevertDB currently holds an open connection. */
  isConnected(): boolean {
    return this.connected && this.driver.isConnected();
  }

  /**
   * Start capturing INSERT/UPDATE/DELETE on the given tables by installing
   * MySQL triggers. Idempotent: already-tracked tables are refreshed.
   */
  async track(options: TrackOptions): Promise<void> {
    await this.changeManager.install(options);
  }

  /** Stop capturing on the given tables. Captured history is preserved. */
  async untrack(tables: readonly string[], schema?: string): Promise<void> {
    await this.changeManager.uninstall(tables, schema);
  }

  /** List the tables currently being tracked. */
  async listTracked(): Promise<TrackedTableRef[]> {
    return this.changeManager.listTracked();
  }

  /** Whether the given table is currently tracked. */
  async isTracking(table: string, schema?: string): Promise<boolean> {
    return this.changeManager.isTracking(table, schema);
  }

  /**
   * Query the change history (newest first, default limit 100).
   *
   * Filters: `table` (bare or `schema.table`), `recordId` (primary key —
   * number/string for single-column keys, object for composite keys),
   * `from`/`to` period, `userId`, `changesetId`, `id`, `activeOnly`,
   * `limit`/`offset`.
   */
  async history(query: HistoryQuery = {}): Promise<Change[]> {
    return this.historyManager.query(query);
  }

  /** Look up a single change by its unique id. */
  async getChange(id: string): Promise<Change | null> {
    return this.historyManager.get(id);
  }

  /**
   * Escape hatch for advanced use: the underlying driver implementing
   * {@link DatabaseDriver}.
   */
  getDriver(): DatabaseDriver {
    return this.driver;
  }

  /** Repository access for programmatic history persistence. */
  getHistoryRepository(): MySQLHistoryRepository {
    return this.historyRepository;
  }

  /**
   * Analyze a change without mutating anything: what `undo()` would do,
   * the current row state, the projected post-undo state, and any
   * conflict that would block the revert.
   *
   * @throws {UndoNotFoundError} when the change id does not exist.
   */
  async preview(id: string): Promise<UndoPreview> {
    return this.undoManager.preview(id);
  }

  /**
   * Revert a single change atomically (compensating INSERT/UPDATE/DELETE
   * plus history bookkeeping in one transaction). When the row state no
   * longer matches the capture, nothing is mutated and `ConflictError`
   * is thrown — unless `strategy: 'force'` is requested explicitly.
   *
   * @throws {UndoNotFoundError} when the change id does not exist.
   * @throws {ConflictError} when the undo is unsafe.
   */
  async undo(id: string, options?: UndoOptions): Promise<UndoPreview> {
    return this.undoManager.undo(id, options);
  }

  /**
   * Undo the most recent change that has not been reverted yet.
   *
   * @throws {UndoNotFoundError} when there is no active change.
   * @throws {ConflictError} when the undo is unsafe.
   */
  async undoLast(options?: UndoOptions): Promise<UndoPreview> {
    return this.undoManager.undoLast(options);
  }

  /** ChangeSet persistence. */
  async saveChangeSet(changeSet: ChangeSet): Promise<void> {
    await this.getHistoryRepository().saveChangeSet(changeSet);
  }

  async findChangeSet(id: string): Promise<ChangeSet | null> {
    return this.getHistoryRepository().findChangeSet(id);
  }

  /**
   * Run `fn` inside one transaction whose captured changes are grouped
   * into a single change set. All DML must go through the provided `tx`
   * so it commits/rolls back together with the change set.
   *
   * @throws {ValidationError} when `label` or `fn` are invalid.
   */
  async runChangeSet(
    label: string | null,
    fn: (tx: TransactionContext) => Promise<void>,
  ): Promise<ChangeSet> {
    return this.changeSetManager.runChangeSet(label, fn);
  }

  /**
   * Revert every change of a change set atomically, in an order that
   * keeps foreign keys valid after each compensating statement. Changes
   * already reverted are skipped, so a partially-applied change set can
   * be resumed by calling this again.
   *
   * @returns one preview per change of the set, newest first.
   * @throws {UndoNotFoundError} when the change set does not exist or has
   *   no active changes left.
   * @throws {ConflictError} when the undo is unsafe — nothing is mutated.
   */
  async undoChangeSet(id: string, options?: UndoOptions): Promise<UndoPreview[]> {
    return this.changeSetManager.undoChangeSet(id, options);
  }
}
