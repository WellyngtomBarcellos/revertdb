import type { DatabaseDriver } from '../../contracts/DatabaseDriver';
import { TableNotFoundError } from '../../exceptions/TableNotFoundError';
import { TrackingError } from '../../exceptions/TrackingError';
import { assertIdentifier } from '../../utils/sqlIdentifiers';
import type { ColumnMetadata, TableMetadata } from '../../models/TableMetadata';

interface ColumnRow {
  COLUMN_NAME: string;
  DATA_TYPE: string;
  COLUMN_TYPE: string;
  IS_NULLABLE: string;
  EXTRA: string;
}

interface PkRow {
  COLUMN_NAME: string;
}

/**
 * Reads structural metadata (columns, primary key) from `information_schema`.
 */
export class MySQLInspector {
  constructor(private readonly driver: DatabaseDriver) {}

  /**
   * Inspect a table's columns and primary key.
   * @throws {TableNotFoundError} when the table does not exist.
   * @throws {TrackingError} when the table has no primary key.
   */
  async inspectTable(schema: string, table: string): Promise<TableMetadata> {
    assertIdentifier(schema, 'schema name');
    assertIdentifier(table, 'table name');

    const columnsResult = await this.driver.execute<ColumnRow>(
      'SELECT `COLUMN_NAME`, `DATA_TYPE`, `COLUMN_TYPE`, `IS_NULLABLE`, `EXTRA` ' +
        'FROM information_schema.`COLUMNS` ' +
        'WHERE `TABLE_SCHEMA` = ? AND `TABLE_NAME` = ? ' +
        'ORDER BY `ORDINAL_POSITION`',
      [schema, table],
    );
    if (columnsResult.rows.length === 0) {
      throw new TableNotFoundError(`${schema}.${table}`);
    }

    const pkResult = await this.driver.execute<PkRow>(
      'SELECT `COLUMN_NAME` ' +
        'FROM information_schema.`STATISTICS` ' +
        'WHERE `TABLE_SCHEMA` = ? AND `TABLE_NAME` = ? AND `INDEX_NAME` = ? ' +
        'ORDER BY `SEQ_IN_INDEX`',
      [schema, table, 'PRIMARY'],
    );
    if (pkResult.rows.length === 0) {
      throw new TrackingError(
        `Table ${schema}.${table} has no primary key; RevertDB requires a primary key to track it`,
      );
    }

    const columns: ColumnMetadata[] = columnsResult.rows.map((row) => ({
      name: row.COLUMN_NAME,
      dataType: row.DATA_TYPE.toLowerCase(),
      columnType: row.COLUMN_TYPE,
      isNullable: row.IS_NULLABLE === 'YES',
      isGenerated: /GENERATED/i.test(row.EXTRA),
      isAutoIncrement: /auto_increment/i.test(row.EXTRA),
    }));

    return {
      schema,
      table,
      columns,
      primaryKey: pkResult.rows.map((row) => row.COLUMN_NAME),
    };
  }
}
