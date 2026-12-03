import { describe, expect, it } from 'vitest';

import type {
  DatabaseDriver,
  QueryResult,
  TransactionContext,
} from '../../src/contracts/DatabaseDriver';
import type { HistoryQuery } from '../../src/contracts/HistoryRepository';
import { ConflictError } from '../../src/exceptions/ConflictError';
import { QueryError } from '../../src/exceptions/QueryError';
import { UndoNotFoundError } from '../../src/exceptions/UndoNotFoundError';
import { ValidationError } from '../../src/exceptions/ValidationError';
import type { RegistryReader } from '../../src/history/HistoryManager';
import type { Change, RowImage } from '../../src/models/Change';
import type { TableMetadata } from '../../src/models/TableMetadata';
import { UndoManager, type UndoChangeReader } from '../../src/undo/UndoManager';

const meta: TableMetadata = {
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
      name: 'name',
      dataType: 'varchar',
      columnType: 'varchar(100)',
      isNullable: false,
      isGenerated: false,
      isAutoIncrement: false,
    },
  ],
  primaryKey: ['id'],
};

function makeChange(overrides: Partial<Change> = {}): Change {
  return {
    id: 'change-1',
    changesetId: null,
    schema: 'app',
    table: 'users',
    primaryKey: 1,
    operation: 'UPDATE',
    previousState: { id: 1, name: 'Ana' },
    newState: { id: 1, name: 'Beatriz' },
    timestamp: new Date('2026-01-01T00:00:00Z'),
    userId: null,
    connectionId: null,
    revertedAt: null,
    ...overrides,
  };
}

/** Mutable world the fake driver serves reads from. */
interface FakeWorld {
  /** Canonical current row image (null = row absent). */
  state: RowImage | null;
  /** Simulate a dropped table (errno 1146) on state reads. */
  tableMissing: boolean;
  /** History row returned by the in-transaction lock: `undefined` = exists
   * and not yet reverted, `null` = the row is missing. */
  historyRow?: { reverted_at_us: string | number | null } | null;
  /** Transactions to fail with a deadlock before running the callback. */
  deadlocks: number;
}

interface RecordedStatement {
  sql: string;
  params: readonly unknown[];
}

function dispatch<T>(
  world: FakeWorld,
  log: RecordedStatement[],
  sql: string,
  params: readonly unknown[],
): QueryResult<T> {
  log.push({ sql, params });
  if (sql.startsWith('SELECT') && sql.includes('JSON_OBJECT')) {
    if (world.tableMissing) {
      throw new QueryError("Table 'app.users' doesn't exist", { errno: 1146 });
    }
    const rows = world.state === null ? [] : [{ state: world.state }];
    return { rows: rows as T[], affectedRows: 0, insertId: 0 };
  }
  if (sql.startsWith('SELECT') && sql.includes('`revertdb`.`changes`')) {
    if (world.historyRow === null) {
      return { rows: [], affectedRows: 0, insertId: 0 };
    }
    const rows = [world.historyRow ?? { reverted_at_us: null }];
    return { rows: rows as T[], affectedRows: 0, insertId: 0 };
  }
  if (sql.startsWith('SELECT') && sql.includes('UNIX_TIMESTAMP')) {
    return { rows: [{ us: 1_700_000_000_000_000 }] as T[], affectedRows: 0, insertId: 0 };
  }
  return { rows: [], affectedRows: 1, insertId: 0 };
}

class FakeDriver implements DatabaseDriver {
  readonly statements: RecordedStatement[] = [];
  txCount = 0;

  constructor(private readonly world: FakeWorld) {}

  async connect(): Promise<void> {}
  async disconnect(): Promise<void> {}
  isConnected(): boolean {
    return true;
  }

  query<T = Record<string, unknown>>(
    sql: string,
    params: readonly unknown[] = [],
  ): Promise<QueryResult<T>> {
    return Promise.resolve(dispatch<T>(this.world, this.statements, sql, params));
  }

  execute<T = Record<string, unknown>>(
    sql: string,
    params: readonly unknown[] = [],
  ): Promise<QueryResult<T>> {
    return Promise.resolve(dispatch<T>(this.world, this.statements, sql, params));
  }

  async transaction<T>(fn: (tx: TransactionContext) => Promise<T>): Promise<T> {
    if (this.world.deadlocks > 0) {
      this.world.deadlocks -= 1;
      throw new QueryError('Deadlock found when trying to get lock', { errno: 1213 });
    }
    this.txCount += 1;
    const world = this.world;
    const log = this.statements;
    const tx: TransactionContext = {
      query: (sql, params = []) => Promise.resolve(dispatch(world, log, sql, params)),
      execute: (sql, params = []) => Promise.resolve(dispatch(world, log, sql, params)),
    };
    return fn(tx);
  }
}

class FakeChanges implements UndoChangeReader {
  constructor(private items: Change[]) {}

  findById(id: string): Promise<Change | null> {
    return Promise.resolve(this.items.find((c) => c.id === id) ?? null);
  }

  find(query: HistoryQuery = {}): Promise<Change[]> {
    let rows = [...this.items];
    if (query.activeOnly === true) rows = rows.filter((c) => c.revertedAt === null);
    rows.sort((a, b) => b.timestamp.getTime() - a.timestamp.getTime());
    if (query.limit !== undefined) rows = rows.slice(0, query.limit);
    return Promise.resolve(rows);
  }
}

class FakeRegistry implements RegistryReader {
  constructor(private meta: TableMetadata | null) {}

  getRegistered(): Promise<TableMetadata | null> {
    return Promise.resolve(this.meta);
  }
}

function setup(
  options: {
    changes?: Change[];
    meta?: TableMetadata | null;
    world?: Partial<FakeWorld>;
  } = {},
): { manager: UndoManager; driver: FakeDriver; world: FakeWorld; changes: Change[] } {
  const world: FakeWorld = {
    state: { id: 1, name: 'Beatriz' },
    tableMissing: false,
    deadlocks: 0,
    ...options.world,
  };
  const changes = options.changes ?? [makeChange()];
  const driver = new FakeDriver(world);
  const manager = new UndoManager(
    new FakeChanges(changes),
    new FakeRegistry(options.meta === undefined ? meta : options.meta),
    driver,
  );
  return { manager, driver, world, changes };
}

describe('UndoManager.preview', () => {
  it('throws UndoNotFoundError for an unknown change id', async () => {
    const { manager } = setup();
    await expect(manager.preview('nope')).rejects.toThrow(UndoNotFoundError);
    await expect(manager.preview('')).rejects.toThrow(ValidationError);
  });

  it('reports UNTRACKED_TABLE when registry metadata is gone', async () => {
    const { manager } = setup({ meta: null });
    const preview = await manager.preview('change-1');
    expect(preview.canUndo).toBe(false);
    expect(preview.conflict?.reason).toBe('UNTRACKED_TABLE');
    expect(preview.currentState).toBeNull();
    expect(preview.compensatingAction).toBe('UPDATE');
  });

  it('reports TABLE_MISSING when the table was dropped', async () => {
    const { manager } = setup({ world: { tableMissing: true } });
    const preview = await manager.preview('change-1');
    expect(preview.canUndo).toBe(false);
    expect(preview.conflict?.reason).toBe('TABLE_MISSING');
  });

  it('reports ALREADY_REVERTED for a reverted change', async () => {
    const { manager } = setup({
      changes: [makeChange({ revertedAt: new Date() })],
    });
    const preview = await manager.preview('change-1');
    expect(preview.canUndo).toBe(false);
    expect(preview.conflict?.reason).toBe('ALREADY_REVERTED');
  });

  it('returns a clean preview when the state matches', async () => {
    const { manager, driver } = setup();
    const preview = await manager.preview('change-1');
    expect(preview.canUndo).toBe(true);
    expect(preview.conflict).toBeNull();
    expect(preview.currentState).toEqual({ id: 1, name: 'Beatriz' });
    expect(preview.stateAfterUndo).toEqual({ id: 1, name: 'Ana' });
    expect(preview.compensatingAction).toBe('UPDATE');
    // Preview never runs a transaction.
    expect(driver.txCount).toBe(0);
  });

  it('flags diverged rows with the changed columns', async () => {
    const { manager } = setup({ world: { state: { id: 1, name: 'Carl' } } });
    const preview = await manager.preview('change-1');
    expect(preview.canUndo).toBe(false);
    expect(preview.conflict?.reason).toBe('STATE_DIVERGED');
    expect(preview.conflict?.changedColumns).toEqual(['name']);
  });
});

describe('UndoManager.undo', () => {
  it('throws UndoNotFoundError for an unknown change id', async () => {
    const { manager } = setup();
    await expect(manager.undo('nope')).rejects.toThrow(UndoNotFoundError);
  });

  it('throws ConflictError without a transaction when the table is untracked', async () => {
    const { manager, driver } = setup({ meta: null });
    await expect(manager.undo('change-1')).rejects.toThrow(ConflictError);
    expect(driver.txCount).toBe(0);
  });

  it('executes lock, canonical read, compensation and bookkeeping in one transaction', async () => {
    const { manager, driver } = setup();
    const preview = await manager.undo('change-1');

    expect(driver.txCount).toBe(1);
    expect(preview.conflict).toBeNull();
    expect(preview.canUndo).toBe(false);
    expect(preview.currentState).toEqual({ id: 1, name: 'Beatriz' });

    const sqls = driver.statements.map((s) => s.sql);
    expect(sqls[0]).toContain('SET @revertdb_user = NULL');
    expect(sqls[1]).toContain('SET @revertdb_changeset_id = NULL');
    expect(sqls[2]).toContain('FOR UPDATE');
    expect(sqls[2]).toContain('`revertdb`.`changes`');
    expect(sqls[3]).toContain('JSON_OBJECT');
    expect(sqls[3]).toContain('FOR UPDATE');
    expect(sqls[4]).toContain('UNIX_TIMESTAMP');
    const compensation = sqls[5] ?? '';
    expect(compensation).toContain('UPDATE `app`.`users` SET `id` = ?, `name` = ? WHERE `id` = ?');
    expect(
      sqls.filter((s) => s.includes('`revertdb`.`changes`') && s.startsWith('UPDATE')),
    ).toHaveLength(2);
  });

  it('throws STATE_DIVERGED and performs no compensation on abort', async () => {
    const { manager, driver } = setup({ world: { state: { id: 1, name: 'Carl' } } });
    const error = await manager.undo('change-1').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ConflictError);
    expect((error as ConflictError).conflict.reason).toBe('STATE_DIVERGED');
    const touchedTable = driver.statements.some(
      (s) => s.sql.includes('`app`.`users`') && !s.sql.includes('JSON_OBJECT'),
    );
    expect(touchedTable).toBe(false);
  });

  it('throws ALREADY_REVERTED when the history row is locked as reverted', async () => {
    const { manager } = setup({ world: { historyRow: { reverted_at_us: 123 } } });
    const error = await manager.undo('change-1').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ConflictError);
    expect((error as ConflictError).conflict.reason).toBe('ALREADY_REVERTED');
  });

  it('throws TABLE_MISSING when the origin table was dropped', async () => {
    const { manager } = setup({ world: { tableMissing: true } });
    const error = await manager.undo('change-1').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ConflictError);
    expect((error as ConflictError).conflict.reason).toBe('TABLE_MISSING');
  });

  it('applies the compensating action when strategy is force', async () => {
    const { manager, driver } = setup({
      world: { state: { id: 1, name: 'Carl' } },
    });
    const preview = await manager.undo('change-1', { strategy: 'force' });
    expect(preview.conflict).toBeNull();
    expect(driver.txCount).toBe(1);
    expect(driver.statements.some((s) => s.sql.includes('UPDATE `app`.`users` SET'))).toBe(true);
  });

  it('retries once after a deadlock and succeeds', async () => {
    const { manager, driver, world } = setup({ world: { deadlocks: 1 } });
    const preview = await manager.undo('change-1');
    expect(preview.conflict).toBeNull();
    expect(driver.txCount).toBe(1);
    expect(world.deadlocks).toBe(0);
    expect(driver.statements.some((s) => s.sql.includes('SET @revertdb_user'))).toBe(true);
  });

  it('gives up after three deadlocks', async () => {
    const { manager, driver } = setup({ world: { deadlocks: 3 } });
    await expect(manager.undo('change-1')).rejects.toThrow(QueryError);
    expect(driver.txCount).toBe(0);
  });
});

describe('UndoManager.undoLast', () => {
  it('throws when there is no active change', async () => {
    const { manager } = setup({ changes: [makeChange({ revertedAt: new Date() })] });
    await expect(manager.undoLast()).rejects.toThrow(UndoNotFoundError);
  });

  it('undoes the newest active change', async () => {
    const older = makeChange({
      id: 'older',
      timestamp: new Date('2026-01-01T00:00:00Z'),
      newState: { id: 1, name: 'older' },
    });
    const newer = makeChange({
      id: 'newer',
      timestamp: new Date('2026-01-02T00:00:00Z'),
      newState: { id: 1, name: 'newer' },
    });
    const { manager, world } = setup({
      changes: [older, newer],
      world: { state: { id: 1, name: 'newer' } },
    });
    const preview = await manager.undoLast();
    expect(preview.change.id).toBe('newer');
    expect(world.state).toEqual({ id: 1, name: 'newer' });
  });
});
