import type { DatabaseDriver } from '../../contracts/DatabaseDriver';
import type { FkRelation } from '../../models/FkRelation';

interface FkRow {
  CONSTRAINT_NAME: string;
  TABLE_SCHEMA: string;
  TABLE_NAME: string;
  COLUMN_NAME: string;
  REFERENCED_TABLE_SCHEMA: string;
  REFERENCED_TABLE_NAME: string;
  REFERENCED_COLUMN_NAME: string;
}

/** Minimal table reference accepted by {@link MySQLForeignKeyInspector}. */
export interface TableRef {
  schema: string;
  table: string;
}

/**
 * Reads foreign-key relationships from `information_schema` for the undo
 * engine's change-set ordering.
 */
export interface ForeignKeyInspector {
  /**
   * Relations whose child table is one of `tables` AND whose parent table
   * is also one of `tables` (self-references included). One entry per
   * constraint; composite FKs carry aligned column lists.
   */
  relationsWithin(tables: readonly TableRef[]): Promise<FkRelation[]>;
}

function refKey(schema: string, table: string): string {
  return `${schema}.${table}`;
}

/**
 * MySQL implementation of {@link ForeignKeyInspector}.
 *
 * Only relations *between* the requested tables matter for ordering, so
 * the query filters the child side with a row-constructor `IN` over the
 * (schema, table) pairs and the result is filtered on the parent side.
 */
export class MySQLForeignKeyInspector implements ForeignKeyInspector {
  constructor(private readonly driver: DatabaseDriver) {}

  async relationsWithin(tables: readonly TableRef[]): Promise<FkRelation[]> {
    const unique = new Map<string, TableRef>();
    for (const t of tables) unique.set(refKey(t.schema, t.table), t);
    if (unique.size === 0) return [];

    const placeholders = [...unique.values()].map(() => '(?, ?)').join(', ');
    const params = [...unique.values()].flatMap((t) => [t.schema, t.table]);

    const result = await this.driver.execute<FkRow>(
      'SELECT `CONSTRAINT_NAME`, `TABLE_SCHEMA`, `TABLE_NAME`, `COLUMN_NAME`, ' +
        '`REFERENCED_TABLE_SCHEMA`, `REFERENCED_TABLE_NAME`, `REFERENCED_COLUMN_NAME` ' +
        'FROM information_schema.`KEY_COLUMN_USAGE` ' +
        'WHERE `REFERENCED_TABLE_NAME` IS NOT NULL ' +
        `AND (\`TABLE_SCHEMA\`, \`TABLE_NAME\`) IN (${placeholders}) ` +
        'ORDER BY `CONSTRAINT_NAME`, `ORDINAL_POSITION`',
      params,
    );

    // Group column pairs by constraint (constraint names are unique per schema).
    const grouped = new Map<
      string,
      {
        childSchema: string;
        childTable: string;
        childColumns: string[];
        parentSchema: string;
        parentTable: string;
        parentColumns: string[];
      }
    >();
    for (const row of result.rows) {
      const key = `${row.TABLE_SCHEMA}.${row.CONSTRAINT_NAME}`;
      let rel = grouped.get(key);
      if (rel === undefined) {
        rel = {
          childSchema: row.TABLE_SCHEMA,
          childTable: row.TABLE_NAME,
          childColumns: [],
          parentSchema: row.REFERENCED_TABLE_SCHEMA,
          parentTable: row.REFERENCED_TABLE_NAME,
          parentColumns: [],
        };
        grouped.set(key, rel);
      }
      rel.childColumns.push(row.COLUMN_NAME);
      rel.parentColumns.push(row.REFERENCED_COLUMN_NAME);
    }

    return [...grouped.values()].filter((rel) =>
      unique.has(refKey(rel.parentSchema, rel.parentTable)),
    );
  }
}
