import type { HistoryQuery, HistoryRepository } from '../contracts/HistoryRepository';
import type { DatabaseDriver, SqlExecutor } from '../contracts/DatabaseDriver';
import { ValidationError } from '../exceptions/ValidationError';
import type { Change, ChangeOperation, ChangeSet, RowImage } from '../models/Change';
import { CHANGESETS_TABLE, HISTORY_SCHEMA, HISTORY_TABLE } from '../tracking/ChangeCapture';
import { splitQualifiedName } from '../utils/sqlIdentifiers';
import { dateToMicros, microsToDate, microsToUtcSqlString } from '../utils/time';

interface ChangeRow {
  id: string;
  changeset_id: string | null;
  schema_name: string;
  table_name: string;
  primary_key: Record<string, string | number>;
  operation: ChangeOperation;
  previous_state: RowImage | null;
  new_state: RowImage | null;
  changed_at_us: string | number;
  user_id: string | null;
  connection_id: string | number | null;
  reverted_at_us: string | number | null;
}

interface ChangesetRow {
  id: string;
  label: string | null;
  created_at_us: string | number;
  change_ids: string[];
}

const CHANGE_COLUMNS =
  '`id`, `changeset_id`, `schema_name`, `table_name`, `primary_key`, `operation`, ' +
  '`previous_state`, `new_state`, `changed_at_us`, `changed_at`, ' +
  '`user_id`, `connection_id`, `reverted_at_us`';

const CHANGES_FROM = `\`${HISTORY_SCHEMA}\`.\`${HISTORY_TABLE}\``;
const CHANGESETS_FROM = `\`${HISTORY_SCHEMA}\`.\`${CHANGESETS_TABLE}\``;

const INSERT_CHANGE_SQL =
  `INSERT INTO ${CHANGES_FROM} (${CHANGE_COLUMNS}) ` +
  'VALUES (?, ?, ?, ?, CAST(? AS JSON), ?, ' +
  'CAST(? AS JSON), CAST(? AS JSON), ?, ?, ?, ?, ?)';

function rowToChange(row: ChangeRow): Change {
  return {
    id: row.id,
    changesetId: row.changeset_id,
    schema: row.schema_name,
    table: row.table_name,
    primaryKey: row.primary_key,
    operation: row.operation,
    previousState: row.previous_state,
    newState: row.new_state,
    timestamp: microsToDate(row.changed_at_us),
    userId: row.user_id,
    connectionId: row.connection_id === null ? null : Number(row.connection_id),
    revertedAt: row.reverted_at_us === null ? null : microsToDate(row.reverted_at_us),
  };
}

function changeParams(change: Change): unknown[] {
  const micros = dateToMicros(change.timestamp);
  return [
    change.id,
    change.changesetId,
    change.schema,
    change.table,
    JSON.stringify(change.primaryKey),
    change.operation,
    change.previousState === null ? null : JSON.stringify(change.previousState),
    change.newState === null ? null : JSON.stringify(change.newState),
    micros,
    microsToUtcSqlString(micros),
    change.userId,
    change.connectionId,
    change.revertedAt === null ? null : dateToMicros(change.revertedAt),
  ];
}

function assertNonNegativeInt(value: number | undefined, label: string): void {
  if (value === undefined) return;
  if (!Number.isInteger(value) || value < 0) {
    throw new ValidationError(`"${label}" must be a non-negative integer`, {
      value: String(value),
    });
  }
}

/**
 * MySQL implementation of {@link HistoryRepository} against the
 * `revertdb.changes` / `revertdb.changesets` tables.
 *
 * All parameterized statements use server-side prepared statements
 * (`execute`); table names embedded in SQL are validated identifiers.
 */
export class MySQLHistoryRepository implements HistoryRepository {
  constructor(private readonly driver: DatabaseDriver) {}

  async save(change: Change): Promise<void> {
    await this.driver.execute(INSERT_CHANGE_SQL, changeParams(change));
  }

  async saveMany(changes: readonly Change[]): Promise<void> {
    if (changes.length === 0) return;
    await this.driver.transaction(async (tx) => {
      for (const change of changes) {
        await tx.execute(INSERT_CHANGE_SQL, changeParams(change));
      }
    });
  }

  async findById(id: string): Promise<Change | null> {
    const result = await this.driver.execute<ChangeRow>(
      `SELECT ${CHANGE_COLUMNS} FROM ${CHANGES_FROM} WHERE \`id\` = ?`,
      [id],
    );
    const row = result.rows[0];
    return row ? rowToChange(row) : null;
  }

  async find(query: HistoryQuery = {}): Promise<Change[]> {
    assertNonNegativeInt(query.limit, 'limit');
    assertNonNegativeInt(query.offset, 'offset');

    const conditions: string[] = [];
    const params: unknown[] = [];

    if (query.id !== undefined) {
      conditions.push('`id` = ?');
      params.push(query.id);
    }
    if (query.table !== undefined) {
      const parts = splitQualifiedName(query.table, 'table');
      if (parts.length === 2) {
        conditions.push('`schema_name` = ?');
        params.push(parts[0]);
        conditions.push('`table_name` = ?');
        params.push(parts[1]);
      } else {
        conditions.push('`table_name` = ?');
        params.push(parts[0]);
      }
    }
    if (query.recordId !== undefined) {
      if (typeof query.recordId !== 'object' || query.recordId === null) {
        throw new ValidationError(
          'HistoryRepository.find requires recordId to be a full primary-key object; ' +
            'primitive ids are resolved by RevertDB.history()',
        );
      }
      conditions.push('JSON_CONTAINS(`primary_key`, CAST(? AS JSON))');
      params.push(JSON.stringify(query.recordId));
    }
    if (query.from !== undefined) {
      conditions.push('`changed_at_us` >= ?');
      params.push(dateToMicros(query.from));
    }
    if (query.to !== undefined) {
      conditions.push('`changed_at_us` <= ?');
      params.push(dateToMicros(query.to));
    }
    if (query.userId !== undefined) {
      conditions.push('`user_id` = ?');
      params.push(query.userId);
    }
    if (query.changesetId !== undefined) {
      conditions.push('`changeset_id` = ?');
      params.push(query.changesetId);
    }
    if (query.activeOnly === true) {
      conditions.push('`reverted_at_us` IS NULL');
    }

    const where = conditions.length > 0 ? ` WHERE ${conditions.join(' AND ')}` : '';
    const limit = query.limit ?? 100;
    const offset = query.offset ?? 0;
    const sql =
      `SELECT ${CHANGE_COLUMNS} FROM ${CHANGES_FROM}${where} ` +
      'ORDER BY `changed_at_us` DESC, `id` LIMIT ? OFFSET ?';
    params.push(limit, offset);

    const result = await this.driver.execute<ChangeRow>(sql, params);
    return result.rows.map(rowToChange);
  }

  async findLast(table?: string): Promise<Change | null> {
    const conditions: string[] = [];
    const params: unknown[] = [];
    if (table !== undefined) {
      const parts = splitQualifiedName(table, 'table');
      if (parts.length === 2) {
        conditions.push('`schema_name` = ?');
        params.push(parts[0]);
        conditions.push('`table_name` = ?');
        params.push(parts[1]);
      } else {
        conditions.push('`table_name` = ?');
        params.push(parts[0]);
      }
    }
    const where = conditions.length > 0 ? ` WHERE ${conditions.join(' AND ')}` : '';
    const result = await this.driver.execute<ChangeRow>(
      `SELECT ${CHANGE_COLUMNS} FROM ${CHANGES_FROM}${where} ` +
        'ORDER BY `changed_at_us` DESC, `id` LIMIT 1',
      params,
    );
    const row = result.rows[0];
    return row ? rowToChange(row) : null;
  }

  async markReverted(id: string, at: Date): Promise<void> {
    await this.driver.execute(
      `UPDATE ${CHANGES_FROM} SET \`reverted_at_us\` = ? ` +
        'WHERE `id` = ? AND `reverted_at_us` IS NULL',
      [dateToMicros(at), id],
    );
  }

  async saveChangeSet(changeSet: ChangeSet, executor: SqlExecutor = this.driver): Promise<void> {
    await executor.execute(
      `INSERT INTO ${CHANGESETS_FROM} (\`id\`, \`label\`, \`created_at_us\`, \`change_ids\`) ` +
        'VALUES (?, ?, ?, CAST(? AS JSON))',
      [
        changeSet.id,
        changeSet.label,
        dateToMicros(changeSet.createdAt),
        JSON.stringify(changeSet.changeIds),
      ],
    );
  }

  async findChangeSet(id: string): Promise<ChangeSet | null> {
    const result = await this.driver.execute<ChangesetRow>(
      `SELECT \`id\`, \`label\`, \`created_at_us\`, \`change_ids\` FROM ${CHANGESETS_FROM} WHERE \`id\` = ?`,
      [id],
    );
    const row = result.rows[0];
    if (!row) return null;
    return {
      id: row.id,
      label: row.label,
      createdAt: microsToDate(row.created_at_us),
      changeIds: row.change_ids,
    };
  }
}
