import type { HistoryQuery } from '../contracts/HistoryRepository';
import type { Change } from '../models/Change';
import type { TableMetadata } from '../models/TableMetadata';
import { TrackingError } from '../exceptions/TrackingError';
import { ValidationError } from '../exceptions/ValidationError';
import { deriveEncoding } from '../tracking/columnEncoding';
import { splitQualifiedName } from '../utils/sqlIdentifiers';

/** Read access to the tracking registry needed for PK resolution. */
export interface RegistryReader {
  getRegistered(schema: string, table: string): Promise<TableMetadata | null>;
}

/** Minimal repository surface used by the manager. */
export interface ChangeReader {
  find(query?: HistoryQuery): Promise<Change[]>;
  findById(id: string): Promise<Change | null>;
}

const INT_DATA_TYPES = new Set(['tinyint', 'smallint', 'mediumint', 'int', 'bigint']);

function coercePkValue(
  value: string | number,
  dataType: string,
  encoding: ReturnType<typeof deriveEncoding>,
): string | number {
  if (encoding === 'decimal-string' && typeof value === 'number') {
    return String(value);
  }
  if (
    INT_DATA_TYPES.has(dataType) &&
    typeof value === 'string' &&
    /^-?\d+$/.test(value) &&
    Number.isSafeInteger(Number(value))
  ) {
    return Number(value);
  }
  return value;
}

/**
 * Public history query layer: resolves table references against the
 * connection schema, resolves primitive record ids against the tracking
 * registry (primary key metadata) and applies a default result limit.
 */
export class HistoryManager {
  constructor(
    private readonly reader: ChangeReader,
    private readonly registry: RegistryReader,
    private readonly defaultSchema: string,
  ) {}

  /**
   * Query the change history (newest first, default limit 100).
   * @throws {ValidationError} when the query is inconsistent.
   * @throws {TrackingError} when a primitive `recordId` references an
   * untracked table (registry metadata is required to resolve it).
   */
  async query(query: HistoryQuery = {}): Promise<Change[]> {
    const resolved = await this.resolve(query);
    return this.reader.find({ ...resolved, limit: resolved.limit ?? 100 });
  }

  /** Look up a single change by id. */
  async get(id: string): Promise<Change | null> {
    return this.reader.findById(id);
  }

  private async resolve(query: HistoryQuery): Promise<HistoryQuery> {
    let schema: string | undefined;
    let table: string | undefined;
    if (query.table !== undefined) {
      const parts = splitQualifiedName(query.table, 'table');
      if (parts.length === 2) {
        schema = parts[0];
        table = parts[1];
      } else {
        schema = this.defaultSchema;
        table = parts[0];
      }
    }

    if (query.recordId === undefined) {
      return table === undefined ? { ...query } : { ...query, table: `${schema}.${table}` };
    }

    if (table === undefined || schema === undefined) {
      throw new ValidationError('"table" is required when recordId is provided');
    }

    const qualifiedTable = `${schema}.${table}`;

    if (typeof query.recordId === 'object' && query.recordId !== null) {
      const meta = await this.registry.getRegistered(schema, table);
      const recordId = meta ? this.coerceObjectPk(query.recordId, meta) : query.recordId;
      return { ...query, table: qualifiedTable, recordId };
    }

    const meta = await this.registry.getRegistered(schema, table);
    if (!meta) {
      throw new TrackingError(
        `Table ${qualifiedTable} is not tracked; cannot resolve primitive recordId. ` +
          'Track it first or pass the full primary-key object.',
      );
    }
    if (meta.primaryKey.length !== 1) {
      throw new ValidationError(
        `Table ${qualifiedTable} has a composite primary key; ` +
          'recordId must be an object with all key columns',
        { value: String(query.recordId) },
      );
    }
    const pkName = meta.primaryKey[0];
    if (pkName === undefined) {
      throw new TrackingError(`Table ${qualifiedTable} has no primary key in its registry entry`);
    }
    const column = meta.columns.find((c) => c.name === pkName);
    const dataType = column?.dataType ?? 'varchar';
    const encoding = deriveEncoding(dataType);
    const value = coercePkValue(query.recordId, dataType, encoding);
    return { ...query, table: qualifiedTable, recordId: { [pkName]: value } };
  }

  private coerceObjectPk(
    recordId: Record<string, string | number>,
    meta: TableMetadata,
  ): Record<string, string | number> {
    const out: Record<string, string | number> = { ...recordId };
    for (const pkName of meta.primaryKey) {
      const value = out[pkName];
      if (value === undefined) continue;
      const column = meta.columns.find((c) => c.name === pkName);
      if (!column) continue;
      out[pkName] = coercePkValue(value, column.dataType, deriveEncoding(column.dataType));
    }
    return out;
  }
}
