import { describe, expect, it } from 'vitest';

import type { HistoryQuery } from '../../src/contracts/HistoryRepository';
import { HistoryManager } from '../../src/history/HistoryManager';
import { TrackingError } from '../../src/exceptions/TrackingError';
import { ValidationError } from '../../src/exceptions/ValidationError';
import type { Change } from '../../src/models/Change';
import type { TableMetadata } from '../../src/models/TableMetadata';

const usersMeta: TableMetadata = {
  schema: 'app',
  table: 'users',
  columns: [
    {
      name: 'id',
      dataType: 'int',
      columnType: 'int',
      isNullable: false,
      isGenerated: false,
      isAutoIncrement: true,
    },
    {
      name: 'balance',
      dataType: 'decimal',
      columnType: 'decimal(12,2)',
      isNullable: false,
      isGenerated: false,
      isAutoIncrement: false,
    },
  ],
  primaryKey: ['id'],
};

const ordersMeta: TableMetadata = {
  schema: 'app',
  table: 'orders',
  columns: [
    {
      name: 'order_id',
      dataType: 'int',
      columnType: 'int',
      isNullable: false,
      isGenerated: false,
      isAutoIncrement: false,
    },
    {
      name: 'product_id',
      dataType: 'int',
      columnType: 'int',
      isNullable: false,
      isGenerated: false,
      isAutoIncrement: false,
    },
  ],
  primaryKey: ['order_id', 'product_id'],
};

const balanceMeta: TableMetadata = {
  schema: 'app',
  table: 'ledger',
  columns: [
    {
      name: 'entry_id',
      dataType: 'bigint',
      columnType: 'bigint',
      isNullable: false,
      isGenerated: false,
      isAutoIncrement: false,
    },
    {
      name: 'amount',
      dataType: 'decimal',
      columnType: 'decimal(12,2)',
      isNullable: false,
      isGenerated: false,
      isAutoIncrement: false,
    },
  ],
  primaryKey: ['entry_id'],
};

function makeManager(
  registry: Record<string, TableMetadata>,
  capture: { queries: HistoryQuery[] },
): HistoryManager {
  const reader = {
    find(query: HistoryQuery = {}): Promise<Change[]> {
      capture.queries.push(query);
      return Promise.resolve([]);
    },
    findById(): Promise<Change | null> {
      return Promise.resolve(null);
    },
  };
  const registryReader = {
    getRegistered(schema: string, table: string): Promise<TableMetadata | null> {
      return Promise.resolve(registry[`${schema}.${table}`] ?? null);
    },
  };
  return new HistoryManager(reader, registryReader, 'app');
}

describe('HistoryManager.query', () => {
  it('passes through queries without recordId', async () => {
    const capture = { queries: [] as HistoryQuery[] };
    const manager = makeManager({ 'app.users': usersMeta }, capture);
    await manager.query({ table: 'users', userId: 'alice', limit: 5 });
    expect(capture.queries[0]).toEqual({
      table: 'app.users',
      userId: 'alice',
      limit: 5,
    });
  });

  it('qualifies bare table names with the default schema', async () => {
    const capture = { queries: [] as HistoryQuery[] };
    const manager = makeManager({}, capture);
    await manager.query({ table: 'users' });
    expect(capture.queries[0]?.table).toBe('app.users');
    expect(capture.queries[0]?.limit).toBe(100); // default limit applied
  });

  it('keeps explicitly qualified table names', async () => {
    const capture = { queries: [] as HistoryQuery[] };
    const manager = makeManager({}, capture);
    await manager.query({ table: 'other.users' });
    expect(capture.queries[0]?.table).toBe('other.users');
  });

  it('resolves a primitive recordId via the registry primary key', async () => {
    const capture = { queries: [] as HistoryQuery[] };
    const manager = makeManager({ 'app.users': usersMeta }, capture);
    await manager.query({ table: 'users', recordId: 10 });
    expect(capture.queries[0]?.recordId).toEqual({ id: 10 });
    expect(capture.queries[0]?.table).toBe('app.users');
  });

  it('coerces string int ids to numbers', async () => {
    const capture = { queries: [] as HistoryQuery[] };
    const manager = makeManager({ 'app.users': usersMeta }, capture);
    await manager.query({ table: 'users', recordId: '10' as unknown as number });
    expect(capture.queries[0]?.recordId).toEqual({ id: 10 });
  });

  it('coerces string bigint ids to safe numbers', async () => {
    const capture = { queries: [] as HistoryQuery[] };
    const manager = makeManager({ 'app.ledger': balanceMeta }, capture);
    await manager.query({ table: 'ledger', recordId: '7' as unknown as number });
    expect(capture.queries[0]?.recordId).toEqual({ entry_id: 7 });
  });

  it('coerces numeric decimal-key ids to decimal strings', async () => {
    const capture = { queries: [] as HistoryQuery[] };
    const decimalPk: TableMetadata = {
      schema: 'app',
      table: 'rates',
      columns: [
        {
          name: 'code',
          dataType: 'decimal',
          columnType: 'decimal(6,2)',
          isNullable: false,
          isGenerated: false,
          isAutoIncrement: false,
        },
      ],
      primaryKey: ['code'],
    };
    const manager = makeManager({ 'app.rates': decimalPk }, capture);
    await manager.query({ table: 'rates', recordId: 10.5 });
    expect(capture.queries[0]?.recordId).toEqual({ code: '10.5' });
  });

  it('passes object recordIds through with per-column coercion', async () => {
    const capture = { queries: [] as HistoryQuery[] };
    const manager = makeManager({ 'app.users': usersMeta }, capture);
    await manager.query({ table: 'users', recordId: { id: '42' } });
    expect(capture.queries[0]?.recordId).toEqual({ id: 42 });
  });

  it('accepts object recordIds even for untracked tables', async () => {
    const capture = { queries: [] as HistoryQuery[] };
    const manager = makeManager({}, capture);
    await manager.query({ table: 'users', recordId: { id: 1 } });
    expect(capture.queries[0]?.recordId).toEqual({ id: 1 });
  });

  it('throws TrackingError for primitive recordId on an untracked table', async () => {
    const capture = { queries: [] as HistoryQuery[] };
    const manager = makeManager({}, capture);
    await expect(manager.query({ table: 'users', recordId: 1 })).rejects.toThrow(TrackingError);
    expect(capture.queries).toHaveLength(0);
  });

  it('throws ValidationError when recordId is given without a table', async () => {
    const capture = { queries: [] as HistoryQuery[] };
    const manager = makeManager({}, capture);
    await expect(manager.query({ recordId: 1 })).rejects.toThrow(ValidationError);
  });

  it('requires an object recordId for composite primary keys', async () => {
    const capture = { queries: [] as HistoryQuery[] };
    const manager = makeManager({ 'app.orders': ordersMeta }, capture);
    await expect(manager.query({ table: 'orders', recordId: 1 })).rejects.toThrow(ValidationError);
    await manager.query({ table: 'orders', recordId: { order_id: 1, product_id: 2 } });
    expect(capture.queries[0]?.recordId).toEqual({ order_id: 1, product_id: 2 });
  });
});
