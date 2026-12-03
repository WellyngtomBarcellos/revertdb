import type { TrackOptions } from '../contracts/ChangeTracker';
import { ValidationError } from '../exceptions/ValidationError';
import type { TableMetadata, TrackedTableRef } from '../models/TableMetadata';
import type { MySQLTriggerManager } from '../drivers/mysql/MySQLTriggerManager';
import { HISTORY_SCHEMA } from '../tracking/ChangeCapture';
import { ChangeRecorder } from '../tracking/ChangeRecorder';

export interface ChangeManagerDeps {
  triggerManager: MySQLTriggerManager;
  recorder: ChangeRecorder;
  /** Schema used for bare table names (the connection database). */
  defaultSchema: string;
}

function assertTablesArray(tables: unknown): asserts tables is string[] {
  if (!Array.isArray(tables)) {
    throw new ValidationError('"tables" must be an array of table names');
  }
}

function assertTrackable(schema: string, table: string): void {
  if (schema.toLowerCase() === HISTORY_SCHEMA) {
    throw new ValidationError(
      `Cannot track "${schema}.${table}": the "${HISTORY_SCHEMA}" schema is reserved for RevertDB bookkeeping`,
      { value: table },
    );
  }
}

function resolveRef(
  ref: string,
  optionsSchema: string | undefined,
  defaultSchema: string,
): { schema: string; table: string } {
  return ChangeRecorder.resolveTableRef(ref, optionsSchema ?? defaultSchema);
}

/**
 * Orchestrates change tracking: validates table references, ensures the
 * history store exists, installs capture triggers and maintains the
 * tracking registry.
 */
export class ChangeManager {
  private readonly triggerManager: MySQLTriggerManager;
  private readonly recorder: ChangeRecorder;
  private readonly defaultSchema: string;

  constructor(deps: ChangeManagerDeps) {
    this.triggerManager = deps.triggerManager;
    this.recorder = deps.recorder;
    this.defaultSchema = deps.defaultSchema;
  }

  /** Install tracking on the given tables. Idempotent per table. */
  async install(options: TrackOptions): Promise<void> {
    if (options == null) {
      throw new ValidationError('"tables" must be a non-empty array of table names');
    }
    assertTablesArray(options.tables);
    if (options.tables.length === 0) {
      throw new ValidationError('"tables" must be a non-empty array of table names');
    }
    await this.recorder.ensureHistoryStore();
    for (const ref of options.tables) {
      const { schema, table } = resolveRef(ref, options.schema, this.defaultSchema);
      assertTrackable(schema, table);
      const meta = await this.triggerManager.install(schema, table);
      await this.recorder.registerTable(meta);
    }
  }

  /** Remove tracking from the given tables. History rows are preserved. */
  async uninstall(tables: readonly string[], schema?: string): Promise<void> {
    assertTablesArray(tables);
    if (tables.length === 0) {
      throw new ValidationError('"tables" must be a non-empty array of table names');
    }
    for (const ref of tables) {
      const resolved = resolveRef(ref, schema, this.defaultSchema);
      assertTrackable(resolved.schema, resolved.table);
      await this.triggerManager.uninstall(resolved.schema, resolved.table);
      await this.recorder.unregisterTable(resolved.schema, resolved.table);
    }
  }

  /** List tracked tables (from the registry). */
  async listTracked(): Promise<TrackedTableRef[]> {
    await this.recorder.ensureHistoryStore();
    return this.recorder.listRegistered();
  }

  /** Whether a specific table is currently tracked. */
  async isTracking(table: string, schema?: string): Promise<boolean> {
    const resolved = resolveRef(table, schema, this.defaultSchema);
    const meta = await this.recorder.getRegistered(resolved.schema, resolved.table);
    return meta !== null;
  }

  /** Registry lookup used by history queries (primary key resolution). */
  async getMetadata(schema: string, table: string): Promise<TableMetadata | null> {
    return this.recorder.getRegistered(schema, table);
  }
}
