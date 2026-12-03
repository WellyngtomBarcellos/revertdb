/**
 * Options accepted when (un)installing change tracking on tables.
 */
export interface TrackOptions {
  /** Tables to track (bare names or `schema.table`). */
  tables: readonly string[];
  /** Default schema for bare table names. Defaults to the connection database. */
  schema?: string;
}

/**
 * Contract for engines that capture DML operations (e.g. via MySQL triggers).
 */
export interface ChangeTracker {
  /**
   * Install capture mechanisms (triggers) on the given tables.
   * Idempotent: tables already tracked are left untouched.
   */
  install(options: TrackOptions): Promise<void>;
  /** Remove capture mechanisms from the given tables. History is preserved. */
  uninstall(tables: readonly string[], schema?: string): Promise<void>;
  /** List tables currently being tracked. */
  listTracked(schema?: string): Promise<string[]>;
  /** Whether a specific table is currently tracked. */
  isTracking(table: string, schema?: string): Promise<boolean>;
}
