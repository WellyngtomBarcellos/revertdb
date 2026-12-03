import type { DatabaseDriver } from '../../contracts/DatabaseDriver';
import type { TableMetadata } from '../../models/TableMetadata';
import {
  buildCreateTriggerStatements,
  buildDropTriggerStatements,
} from '../../tracking/ChangeCapture';
import type { MySQLInspector } from './MySQLInspector';

/**
 * Installs and removes the three capture triggers (AFTER INSERT/UPDATE/DELETE)
 * on a tracked table. Drops-then-creates so `install` is idempotent.
 */
export class MySQLTriggerManager {
  constructor(
    private readonly driver: DatabaseDriver,
    private readonly inspector: MySQLInspector,
  ) {}

  /**
   * Inspect the table and (re)create its capture triggers.
   * @returns the freshly collected table metadata.
   */
  async install(schema: string, table: string): Promise<TableMetadata> {
    const meta = await this.inspector.inspectTable(schema, table);
    await this.drop(schema, table);
    for (const sql of buildCreateTriggerStatements(meta)) {
      await this.driver.query(sql);
    }
    return meta;
  }

  /** Remove the capture triggers if present. History is preserved. */
  async uninstall(schema: string, table: string): Promise<void> {
    await this.drop(schema, table);
  }

  private async drop(schema: string, table: string): Promise<void> {
    for (const sql of buildDropTriggerStatements(schema, table)) {
      await this.driver.query(sql);
    }
  }
}
