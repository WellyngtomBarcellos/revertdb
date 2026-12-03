import type { DatabaseDriver } from '../contracts/DatabaseDriver';
import { ValidationError } from '../exceptions/ValidationError';
import type { TableMetadata, TrackedTableRef } from '../models/TableMetadata';
import { assertIdentifier } from '../utils/sqlIdentifiers';
import {
  CHANGESETS_TABLE,
  HISTORY_SCHEMA,
  HISTORY_TABLE,
  SQL_EPOCH_MICROS,
  TRACKED_TABLES_TABLE,
} from './ChangeCapture';

const CREATE_HISTORY_SCHEMA = `CREATE SCHEMA IF NOT EXISTS \`${HISTORY_SCHEMA}\``;

const CREATE_CHANGES_TABLE = `
CREATE TABLE IF NOT EXISTS \`${HISTORY_SCHEMA}\`.\`${HISTORY_TABLE}\` (
  \`id\` CHAR(36) NOT NULL,
  \`changeset_id\` CHAR(36) DEFAULT NULL,
  \`schema_name\` VARCHAR(64) NOT NULL,
  \`table_name\` VARCHAR(64) NOT NULL,
  \`primary_key\` JSON NOT NULL,
  \`operation\` ENUM('INSERT','UPDATE','DELETE') NOT NULL,
  \`previous_state\` JSON DEFAULT NULL,
  \`new_state\` JSON DEFAULT NULL,
  \`changed_at_us\` BIGINT UNSIGNED NOT NULL,
  \`changed_at\` DATETIME(6) NOT NULL,
  \`user_id\` VARCHAR(255) DEFAULT NULL,
  \`connection_id\` BIGINT UNSIGNED DEFAULT NULL,
  \`reverted_at_us\` BIGINT UNSIGNED DEFAULT NULL,
  PRIMARY KEY (\`id\`),
  KEY \`idx_changes_table_time\` (\`schema_name\`, \`table_name\`, \`changed_at_us\`),
  KEY \`idx_changes_user_time\` (\`user_id\`(64), \`changed_at_us\`),
  KEY \`idx_changes_changeset\` (\`changeset_id\`),
  KEY \`idx_changes_reverted\` (\`reverted_at_us\`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci`.trim();

const CREATE_CHANGESETS_TABLE = `
CREATE TABLE IF NOT EXISTS \`${HISTORY_SCHEMA}\`.\`${CHANGESETS_TABLE}\` (
  \`id\` CHAR(36) NOT NULL,
  \`label\` VARCHAR(255) DEFAULT NULL,
  \`created_at_us\` BIGINT UNSIGNED NOT NULL,
  \`change_ids\` JSON NOT NULL,
  PRIMARY KEY (\`id\`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci`.trim();

const CREATE_TRACKED_TABLES = `
CREATE TABLE IF NOT EXISTS \`${HISTORY_SCHEMA}\`.\`${TRACKED_TABLES_TABLE}\` (
  \`schema_name\` VARCHAR(64) NOT NULL,
  \`table_name\` VARCHAR(64) NOT NULL,
  \`meta_json\` JSON NOT NULL,
  \`tracked_at_us\` BIGINT UNSIGNED NOT NULL,
  PRIMARY KEY (\`schema_name\`, \`table_name\`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci`.trim();

interface RegistryRow {
  schema_name: string;
  table_name: string;
  meta_json: TableMetadata;
}

/**
 * Owns the RevertDB bookkeeping store:
 *
 * - DDL for the `revertdb` schema, the append-only `changes` history table,
 *   the `changesets` table and the `tracked_tables` registry (all idempotent);
 * - CRUD on the tracking registry, which persists each table's structural
 *   metadata for later use by history queries and the undo engine.
 */
export class ChangeRecorder {
  constructor(private readonly driver: DatabaseDriver) {}

  /** Create schema and bookkeeping tables if they do not exist yet. */
  async ensureHistoryStore(): Promise<void> {
    await this.driver.query(CREATE_HISTORY_SCHEMA);
    await this.driver.query(CREATE_CHANGES_TABLE);
    await this.driver.query(CREATE_CHANGESETS_TABLE);
    await this.driver.query(CREATE_TRACKED_TABLES);
  }

  /** Insert or refresh the registry entry for a tracked table. */
  async registerTable(meta: TableMetadata): Promise<void> {
    assertIdentifier(meta.schema, 'schema name');
    assertIdentifier(meta.table, 'table name');
    const updated = await this.driver.execute(
      `UPDATE \`${HISTORY_SCHEMA}\`.\`${TRACKED_TABLES_TABLE}\` ` +
        'SET `meta_json` = ?, `tracked_at_us` = ' +
        SQL_EPOCH_MICROS +
        ' WHERE `schema_name` = ? AND `table_name` = ?',
      [JSON.stringify(meta), meta.schema, meta.table],
    );
    if (updated.affectedRows > 0) return;
    await this.driver.execute(
      `INSERT INTO \`${HISTORY_SCHEMA}\`.\`${TRACKED_TABLES_TABLE}\` ` +
        '(`schema_name`, `table_name`, `meta_json`, `tracked_at_us`) ' +
        'VALUES (?, ?, ?, ' +
        SQL_EPOCH_MICROS +
        ')',
      [meta.schema, meta.table, JSON.stringify(meta)],
    );
  }

  /** Remove a registry entry. History rows are never touched. */
  async unregisterTable(schema: string, table: string): Promise<void> {
    await this.driver.execute(
      `DELETE FROM \`${HISTORY_SCHEMA}\`.\`${TRACKED_TABLES_TABLE}\` ` +
        'WHERE `schema_name` = ? AND `table_name` = ?',
      [schema, table],
    );
  }

  /** Registry entry for one table, or `null` when not tracked. */
  async getRegistered(schema: string, table: string): Promise<TableMetadata | null> {
    const result = await this.driver.execute<RegistryRow>(
      'SELECT `schema_name`, `table_name`, `meta_json` ' +
        `FROM \`${HISTORY_SCHEMA}\`.\`${TRACKED_TABLES_TABLE}\` ` +
        'WHERE `schema_name` = ? AND `table_name` = ?',
      [schema, table],
    );
    const row = result.rows[0];
    if (!row) return null;
    return { ...row.meta_json, schema: row.schema_name, table: row.table_name };
  }

  /** All tracked tables, ordered by schema then name. */
  async listRegistered(): Promise<TrackedTableRef[]> {
    const result = await this.driver.execute<{ schema_name: string; table_name: string }>(
      'SELECT `schema_name`, `table_name` ' +
        `FROM \`${HISTORY_SCHEMA}\`.\`${TRACKED_TABLES_TABLE}\` ` +
        'ORDER BY `schema_name`, `table_name`',
    );
    return result.rows.map((row) => ({ schema: row.schema_name, table: row.table_name }));
  }

  /** Resolve `table` or `schema.table` against a default schema. */
  static resolveTableRef(ref: string, defaultSchema: string): { schema: string; table: string } {
    if (typeof ref !== 'string' || ref.length === 0) {
      throw new ValidationError(`Invalid table reference: ${JSON.stringify(ref)}`);
    }
    const parts = ref.split('.');
    if (parts.length === 1) {
      return { schema: defaultSchema, table: assertIdentifier(parts[0], 'table name') };
    }
    if (parts.length === 2) {
      return {
        schema: assertIdentifier(parts[0], 'schema name'),
        table: assertIdentifier(parts[1], 'table name'),
      };
    }
    throw new ValidationError(`Invalid table reference: "${ref}" (too many qualifiers)`, {
      value: ref,
    });
  }
}
