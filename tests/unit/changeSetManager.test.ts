import { describe, expect, it } from 'vitest';

import type {
  DatabaseDriver,
  QueryResult,
  SqlExecutor,
  TransactionContext,
} from '../../src/contracts/DatabaseDriver';
import type { HistoryQuery } from '../../src/contracts/HistoryRepository';
import { ConflictError } from '../../src/exceptions/ConflictError';
import { UndoNotFoundError } from '../../src/exceptions/UndoNotFoundError';
import { ValidationError } from '../../src/exceptions/ValidationError';
import type { RegistryReader } from '../../src/history/HistoryManager';
import type { Change, ChangeSet, RowImage } from '../../src/models/Change';
import type { FkRelation } from '../../src/models/FkRelation';
import type { TableMetadata } from '../../src/models/TableMetadata';
import {
  ChangeSetManager,
  type ChangeSetHistory,
  type ForeignKeySource,
} from '../../src/undo/ChangeSetManager';
import type {
  BatchConflictMode,
  BatchEntryResult,
  BatchUndoExecutor,
  UndoEntry,
} from '../../src/undo/UndoExecutor';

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
    changesetId: 'cs-1',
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

/** Shared log of events, asserted in order by the tests. */
type Events = string[];

class FakeDriver implements DatabaseDriver {
  readonly statements: string[] = [];
  txCount = 0;
  lastTx: TransactionContext | null = null;
  committed = false;
  rolledBack = false;
  /** Parameter of the last `SET @revertdb_changeset_id = ?` (the new id). */
  lastSetId: string | null = null;

  constructor(
    private readonly world: { state: RowImage | null; changes: Change[] },
    private readonly events: Events,
  ) {}

  async connect(): Promise<void> {}
  async disconnect(): Promise<void> {}
  isConnected(): boolean {
    return true;
  }

  query<T = Record<string, unknown>>(
    sql: string,
    params: readonly unknown[] = [],
  ): Promise<QueryResult<T>> {
    return Promise.resolve(this.dispatch<T>(sql, params));
  }

  execute<T = Record<string, unknown>>(
    sql: string,
    params: readonly unknown[] = [],
  ): Promise<QueryResult<T>> {
    return Promise.resolve(this.dispatch<T>(sql, params));
  }

  async transaction<T>(fn: (tx: TransactionContext) => Promise<T>): Promise<T> {
    this.txCount += 1;
    this.committed = false;
    this.rolledBack = false;
    const tx: TransactionContext = {
      query: (sql, params = []) => Promise.resolve(this.dispatch(sql, params)),
      execute: (sql, params = []) => Promise.resolve(this.dispatch(sql, params)),
    };
    this.lastTx = tx;
    try {
      const result = await fn(tx);
      this.committed = true;
      return result;
    } catch (error) {
      this.rolledBack = true;
      throw error;
    }
  }

  private dispatch<T>(sql: string, params: readonly unknown[]): QueryResult<T> {
    this.statements.push(sql);
    this.events.push(sql);

    if (sql.startsWith('SET @revertdb_changeset_id = ?')) {
      this.lastSetId = String(params[0]);
      return { rows: [], affectedRows: 0, insertId: 0 };
    }
    if (sql.startsWith('SET ')) {
      return { rows: [], affectedRows: 0, insertId: 0 };
    }
    if (sql.includes('`revertdb`.`changes`') && sql.includes('changeset_id')) {
      // collectChangeIds: filter + ASC by (timestamp, id) + LIMIT/OFFSET.
      const changesetId = String(params[0]);
      const limit = Number(params[1]);
      const offset = Number(params[2]);
      const matching = this.world.changes
        .filter((change) => change.changesetId === changesetId)
        .sort((a, b) => a.timestamp.getTime() - b.timestamp.getTime() || a.id.localeCompare(b.id))
        .slice(offset, offset + limit);
      return {
        rows: matching.map((change) => ({ id: change.id })) as T[],
        affectedRows: 0,
        insertId: 0,
      };
    }
    if (sql.includes('JSON_OBJECT')) {
      const rows = this.world.state === null ? [] : [{ state: this.world.state }];
      return { rows: rows as T[], affectedRows: 0, insertId: 0 };
    }
    return { rows: [], affectedRows: 1, insertId: 0 };
  }
}

class FakeHistory implements ChangeSetHistory {
  readonly saveCalls: { changeSet: ChangeSet; executor: SqlExecutor | undefined }[] = [];

  constructor(
    private readonly world: { changes: Change[] },
    private readonly changeSets: Map<string, ChangeSet>,
    private readonly events: Events,
  ) {}

  find(query: HistoryQuery = {}): Promise<Change[]> {
    let rows = [...this.world.changes];
    if (query.changesetId !== undefined) {
      rows = rows.filter((change) => change.changesetId === query.changesetId);
    }
    rows.sort((a, b) => b.timestamp.getTime() - a.timestamp.getTime() || a.id.localeCompare(b.id));
    const offset = query.offset ?? 0;
    const limit = query.limit ?? 100;
    return Promise.resolve(rows.slice(offset, offset + limit));
  }

  findChangeSet(id: string): Promise<ChangeSet | null> {
    return Promise.resolve(this.changeSets.get(id) ?? null);
  }

  saveChangeSet(changeSet: ChangeSet, executor?: SqlExecutor): Promise<void> {
    this.saveCalls.push({ changeSet, executor });
    this.changeSets.set(changeSet.id, changeSet);
    this.events.push('SAVE_CHANGESET');
    return Promise.resolve();
  }
}

class FakeRegistry implements RegistryReader {
  constructor(private meta: TableMetadata | null) {}

  getRegistered(): Promise<TableMetadata | null> {
    return Promise.resolve(this.meta);
  }
}

class FakeForeignKeys implements ForeignKeySource {
  relations: FkRelation[] = [];
  calls: { schema: string; table: string }[][] = [];

  relationsWithin(tables: readonly { schema: string; table: string }[]): Promise<FkRelation[]> {
    this.calls.push(tables.map((t) => ({ ...t })));
    return Promise.resolve(this.relations);
  }
}

interface FakeExecutorCall {
  entries: UndoEntry[];
  force: boolean;
  mode: BatchConflictMode;
}

class FakeExecutor implements BatchUndoExecutor {
  readonly calls: FakeExecutorCall[] = [];
  results: BatchEntryResult[] | ((entries: readonly UndoEntry[]) => BatchEntryResult[]) | null =
    null;
  error: Error | null = null;

  executeBatch(
    entries: readonly UndoEntry[],
    force: boolean,
    mode: BatchConflictMode,
  ): Promise<BatchEntryResult[]> {
    this.calls.push({ entries: [...entries], force, mode });
    if (this.error !== null) return Promise.reject(this.error);
    if (typeof this.results === 'function') return Promise.resolve(this.results(entries));
    const resolved =
      this.results ?? entries.map(() => ({ state: null as RowImage | null, skipped: false }));
    return Promise.resolve(resolved);
  }
}

function setup(
  options: {
    changes?: Change[];
    changeSets?: ChangeSet[];
    meta?: TableMetadata | null;
    relations?: FkRelation[];
    state?: RowImage | null;
  } = {},
): {
  manager: ChangeSetManager;
  driver: FakeDriver;
  history: FakeHistory;
  executor: FakeExecutor;
  foreignKeys: FakeForeignKeys;
  world: { state: RowImage | null; changes: Change[] };
  changeSets: Map<string, ChangeSet>;
  events: Events;
} {
  const events: Events = [];
  const world = {
    state: options.state === undefined ? { id: 1, name: 'Beatriz' } : options.state,
    changes: options.changes ?? [],
  };
  const changeSets = new Map<string, ChangeSet>(
    (options.changeSets ?? []).map((changeSet) => [changeSet.id, changeSet]),
  );
  const driver = new FakeDriver(world, events);
  const history = new FakeHistory(world, changeSets, events);
  const executor = new FakeExecutor();
  const foreignKeys = new FakeForeignKeys();
  foreignKeys.relations = options.relations ?? [];
  const manager = new ChangeSetManager(
    history,
    new FakeRegistry(options.meta === undefined ? meta : options.meta),
    driver,
    foreignKeys,
    executor,
  );
  return { manager, driver, history, executor, foreignKeys, world, changeSets, events };
}

describe('ChangeSetManager.runChangeSet', () => {
  it('rejects invalid labels and callbacks without opening a transaction', async () => {
    const { manager, driver } = setup();
    await expect(
      manager.runChangeSet('label', null as unknown as () => Promise<void>),
    ).rejects.toThrow(ValidationError);
    await expect(
      manager.runChangeSet(42 as unknown as string, () => Promise.resolve()),
    ).rejects.toThrow(ValidationError);
    await expect(manager.runChangeSet('x'.repeat(256), () => Promise.resolve())).rejects.toThrow(
      ValidationError,
    );
    expect(driver.txCount).toBe(0);
  });

  it('tags, collects in capture order, persists inside the tx and clears the tag', async () => {
    const { manager, driver, history, events, world } = setup();
    const captured: string[] = [];

    const changeSet = await manager.runChangeSet('deploy', () => {
      events.push('FN');
      const id = driver.lastSetId!;
      // Simulate what the capture triggers do inside the transaction.
      world.changes.push(
        makeChange({ id: 'c1', changesetId: id, timestamp: new Date('2026-01-01T00:00:01Z') }),
        makeChange({ id: 'c2', changesetId: id, timestamp: new Date('2026-01-01T00:00:03Z') }),
        makeChange({ id: 'c3', changesetId: id, timestamp: new Date('2026-01-01T00:00:02Z') }),
      );
      captured.push(id);
      return Promise.resolve();
    });

    expect(changeSet.id).toBe(captured[0]);
    expect(changeSet.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    expect(changeSet.label).toBe('deploy');
    expect(changeSet.createdAt).toBeInstanceOf(Date);
    // Capture order = ascending changed_at_us, not the push order.
    expect(changeSet.changeIds).toEqual(['c1', 'c3', 'c2']);

    // Persisted through the same transaction that ran the callback.
    expect(history.saveCalls).toHaveLength(1);
    expect(history.saveCalls[0]!.executor).toBe(driver.lastTx);
    expect(driver.committed).toBe(true);
    expect(driver.rolledBack).toBe(false);

    // SET tag first, callback after it, save before the tag is cleared.
    expect(events[0]).toContain('SET @revertdb_changeset_id = ?');
    expect(events.indexOf('FN')).toBeGreaterThan(0);
    expect(events.indexOf('SAVE_CHANGESET')).toBeGreaterThan(events.indexOf('FN'));
    expect(events[events.length - 1]).toBe('SET @revertdb_changeset_id = NULL');
  });

  it('accepts a null label', async () => {
    const { manager } = setup();
    const changeSet = await manager.runChangeSet(null, () => Promise.resolve());
    expect(changeSet.label).toBeNull();
    expect(changeSet.changeIds).toEqual([]);
  });

  it('collects more than one page of change ids', async () => {
    const { manager, driver, world } = setup();
    const total = 1001;
    const changeSet = await manager.runChangeSet('bulk', () => {
      const id = driver.lastSetId!;
      for (let i = 0; i < total; i += 1) {
        world.changes.push(
          makeChange({
            id: `c${String(i).padStart(4, '0')}`,
            changesetId: id,
            timestamp: new Date(1_700_000_000_000 + i),
          }),
        );
      }
      return Promise.resolve();
    });
    expect(changeSet.changeIds).toHaveLength(total);
    expect(changeSet.changeIds[0]).toBe('c0000');
    expect(changeSet.changeIds[total - 1]).toBe('c1000');
    expect(new Set(changeSet.changeIds).size).toBe(total);
  });

  it('rolls everything back when the callback throws, clearing the tag', async () => {
    const { manager, driver, history, events } = setup();
    const boom = new Error('boom');

    await expect(
      manager.runChangeSet('bad', () => {
        events.push('FN');
        throw boom;
      }),
    ).rejects.toBe(boom);

    expect(driver.rolledBack).toBe(true);
    expect(driver.committed).toBe(false);
    expect(history.saveCalls).toHaveLength(0);
    expect(events[events.length - 1]).toBe('SET @revertdb_changeset_id = NULL');
  });
});

describe('ChangeSetManager.undoChangeSet', () => {
  it('rejects an empty id', async () => {
    const { manager } = setup();
    await expect(manager.undoChangeSet('')).rejects.toThrow(ValidationError);
  });

  it('throws UndoNotFoundError for an unknown change set', async () => {
    const { manager } = setup();
    await expect(manager.undoChangeSet('missing')).rejects.toThrow(UndoNotFoundError);
  });

  it('throws UndoNotFoundError when the change set has no changes', async () => {
    const { manager } = setup({
      changeSets: [{ id: 'cs-1', label: null, createdAt: new Date(), changeIds: [] }],
    });
    await expect(manager.undoChangeSet('cs-1')).rejects.toThrow(/contains no changes/);
  });

  it('throws UndoNotFoundError when every change is already reverted', async () => {
    const { manager, executor } = setup({
      changeSets: [{ id: 'cs-1', label: null, createdAt: new Date(), changeIds: ['c1'] }],
      changes: [makeChange({ id: 'c1', revertedAt: new Date() })],
    });
    await expect(manager.undoChangeSet('cs-1')).rejects.toThrow(/no active changes/);
    expect(executor.calls).toHaveLength(0);
  });

  it('throws UNTRACKED_TABLE before touching the executor', async () => {
    const { manager, executor, driver } = setup({
      changeSets: [{ id: 'cs-1', label: null, createdAt: new Date(), changeIds: ['c1'] }],
      changes: [makeChange({ id: 'c1' })],
      meta: null,
    });
    const error = await manager.undoChangeSet('cs-1').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ConflictError);
    expect((error as ConflictError).conflict.reason).toBe('UNTRACKED_TABLE');
    expect(executor.calls).toHaveLength(0);
    expect(driver.txCount).toBe(0);
  });

  it('undoes active changes newest-first and reports already-reverted ones', async () => {
    const older = makeChange({
      id: 'older',
      timestamp: new Date('2026-01-01T00:00:00Z'),
    });
    const newer = makeChange({
      id: 'newer',
      timestamp: new Date('2026-01-02T00:00:00Z'),
    });
    const done = makeChange({
      id: 'done',
      timestamp: new Date('2026-01-03T00:00:00Z'),
      revertedAt: new Date(),
    });
    const { manager, executor, foreignKeys } = setup({
      changeSets: [
        { id: 'cs-1', label: null, createdAt: new Date(), changeIds: ['done', 'older', 'newer'] },
      ],
      changes: [done, newer, older], // repository order: newest first
    });

    const previews = await manager.undoChangeSet('cs-1');

    expect(executor.calls).toHaveLength(1);
    const call = executor.calls[0]!;
    expect(call.entries.map((entry) => entry.change.id)).toEqual(['newer', 'older']);
    expect(call.force).toBe(false);
    expect(call.mode).toBe('skip');
    // FK lookup only sees the tables of active changes.
    expect(foreignKeys.calls[0]).toEqual([{ schema: 'app', table: 'users' }]);

    expect(previews.map((preview) => preview.change.id)).toEqual(['done', 'newer', 'older']);
    expect(previews[0]!.conflict?.reason).toBe('ALREADY_REVERTED');
    expect(previews[0]!.canUndo).toBe(false);
    expect(previews[1]!.canUndo).toBe(false);
    expect(previews[1]!.conflict).toBeNull();
    expect(previews[2]!.canUndo).toBe(false);
    expect(previews[2]!.conflict).toBeNull();
  });

  it('passes strategy force through to the executor', async () => {
    const { manager, executor } = setup({
      changeSets: [{ id: 'cs-1', label: null, createdAt: new Date(), changeIds: ['c1'] }],
      changes: [makeChange({ id: 'c1' })],
    });
    await manager.undoChangeSet('cs-1', { strategy: 'force' });
    expect(executor.calls[0]!.force).toBe(true);
  });

  it('applies FK ordering: parent entry moves behind the child entry', async () => {
    const parent = makeChange({
      id: 'parent',
      table: 'parents',
      operation: 'INSERT',
      newState: { id: 1 },
      timestamp: new Date('2026-01-02T00:00:00Z'),
    });
    const child = makeChange({
      id: 'child',
      table: 'children',
      operation: 'INSERT',
      newState: { id: 10, parent_id: 1 },
      timestamp: new Date('2026-01-01T00:00:00Z'),
    });
    const { manager, executor, foreignKeys } = setup({
      changeSets: [
        { id: 'cs-1', label: null, createdAt: new Date(), changeIds: ['parent', 'child'] },
      ],
      changes: [parent, child], // newest first: parent leads the base order
      relations: [
        {
          childSchema: 'app',
          childTable: 'children',
          childColumns: ['parent_id'],
          parentSchema: 'app',
          parentTable: 'parents',
          parentColumns: ['id'],
        },
      ],
    });

    await manager.undoChangeSet('cs-1');

    expect(foreignKeys.calls[0]).toEqual([
      { schema: 'app', table: 'parents' },
      { schema: 'app', table: 'children' },
    ]);
    expect(executor.calls[0]!.entries.map((entry) => entry.change.id)).toEqual(['child', 'parent']);
  });

  it('marks a change skipped by the executor as ALREADY_REVERTED', async () => {
    const active = makeChange({ id: 'active' });
    const { manager, executor } = setup({
      changeSets: [{ id: 'cs-1', label: null, createdAt: new Date(), changeIds: ['active'] }],
      changes: [active],
    });
    executor.results = () => [{ state: null, skipped: true }];

    const previews = await manager.undoChangeSet('cs-1');

    expect(previews).toHaveLength(1);
    expect(previews[0]!.conflict?.reason).toBe('ALREADY_REVERTED');
    expect(previews[0]!.canUndo).toBe(false);
  });

  it('propagates executor conflicts without returning previews', async () => {
    const { manager, executor } = setup({
      changeSets: [{ id: 'cs-1', label: null, createdAt: new Date(), changeIds: ['c1'] }],
      changes: [makeChange({ id: 'c1' })],
    });
    executor.error = new ConflictError({
      reason: 'STATE_DIVERGED',
      message: 'diverged',
      changedColumns: ['name'],
    });

    const error = await manager.undoChangeSet('cs-1').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ConflictError);
    expect((error as ConflictError).conflict.reason).toBe('STATE_DIVERGED');
  });

  it('returns the executed state in each preview', async () => {
    const state: RowImage = { id: 1, name: 'Ana' };
    const { manager, executor } = setup({
      changeSets: [{ id: 'cs-1', label: null, createdAt: new Date(), changeIds: ['c1'] }],
      changes: [makeChange({ id: 'c1' })],
    });
    executor.results = (entries) => entries.map(() => ({ state, skipped: false }));

    const previews = await manager.undoChangeSet('cs-1');
    expect(previews[0]!.currentState).toEqual(state);
    expect(previews[0]!.stateAfterUndo).toEqual({ id: 1, name: 'Ana' });
  });
});
