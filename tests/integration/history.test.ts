import { randomUUID } from 'node:crypto';

import { describe, expect, it, beforeAll, afterAll } from 'vitest';

import { RevertDB } from '../../src/core/RevertDB';
import { TrackingError } from '../../src/exceptions/TrackingError';
import { ValidationError } from '../../src/exceptions/ValidationError';
import type { Change } from '../../src/models/Change';
import { isMySQLAvailable, testConnection } from '../helpers/testDatabase';

const available = await isMySQLAvailable();
const SCHEMA = testConnection.database ?? 'revertdb_test';

function makeChange(overrides: Partial<Change> = {}): Change {
  return {
    id: randomUUID(),
    changesetId: null,
    schema: SCHEMA,
    table: 'rev_limit',
    primaryKey: { id: 1 },
    operation: 'INSERT',
    previousState: null,
    newState: { id: 1 },
    timestamp: new Date(),
    userId: 'bulk',
    connectionId: null,
    revertedAt: null,
    ...overrides,
  };
}

describe.skipIf(!available)('history queries (integration)', () => {
  const revert = new RevertDB({ driver: 'mysql', connection: testConnection });

  beforeAll(async () => {
    await revert.connect();
    const driver = revert.getDriver();
    await driver.query('DROP TABLE IF EXISTS `rev_hist`');
    await driver.query(
      'CREATE TABLE `rev_hist` (' +
        '`id` INT NOT NULL AUTO_INCREMENT, ' +
        '`label` VARCHAR(100) NOT NULL, ' +
        'PRIMARY KEY (`id`)' +
        ') ENGINE=InnoDB',
    );
    await revert.track({ tables: ['rev_hist'] });
    await driver.execute(
      'DELETE FROM `revertdb`.`changes` WHERE `schema_name` = ? AND `table_name` IN (?, ?)',
      [SCHEMA, 'rev_hist', 'rev_limit'],
    );

    // Three inserts under different user contexts.
    await driver.execute('INSERT INTO `rev_hist` (`id`, `label`) VALUES (?, ?)', [1, 'default']);
    await driver.transaction(async (tx) => {
      await tx.query("SET @revertdb_user = 'alice'");
      await tx.execute('INSERT INTO `rev_hist` (`id`, `label`) VALUES (?, ?)', [2, 'alice-row']);
      await tx.query('SET @revertdb_user = NULL');
    });
    await driver.transaction(async (tx) => {
      await tx.query("SET @revertdb_user = 'bob'");
      await tx.execute('INSERT INTO `rev_hist` (`id`, `label`) VALUES (?, ?)', [3, 'bob-row']);
      await tx.query('SET @revertdb_user = NULL');
    });
  });

  afterAll(async () => {
    const driver = revert.getDriver();
    await revert.untrack(['rev_hist']).catch(() => undefined);
    await driver
      .execute(
        'DELETE FROM `revertdb`.`changes` WHERE `schema_name` = ? AND `table_name` IN (?, ?)',
        [SCHEMA, 'rev_hist', 'rev_limit'],
      )
      .catch(() => undefined);
    await driver.query('DROP TABLE IF EXISTS `rev_hist`').catch(() => undefined);
    await revert.disconnect();
  });

  it('queries history by table, newest first', async () => {
    const history = await revert.history({ table: 'rev_hist' });
    expect(history).toHaveLength(3);
    expect(history[0]?.timestamp.getTime()).toBeGreaterThanOrEqual(
      history[2]?.timestamp.getTime() ?? 0,
    );
    expect(history.every((c) => c.table === 'rev_hist' && c.schema === SCHEMA)).toBe(true);
  });

  it('queries history by primitive recordId', async () => {
    const history = await revert.history({ table: 'rev_hist', recordId: 2 });
    expect(history).toHaveLength(1);
    expect(history[0]?.primaryKey).toEqual({ id: 2 });
    expect(history[0]?.newState?.['label']).toBe('alice-row');
  });

  it('queries history by period', async () => {
    const now = new Date();
    const recent = await revert.history({
      table: 'rev_hist',
      from: new Date(now.getTime() - 60_000),
      to: new Date(now.getTime() + 60_000),
    });
    expect(recent).toHaveLength(3);

    const future = await revert.history({
      table: 'rev_hist',
      from: new Date(now.getTime() + 3_600_000),
    });
    expect(future).toHaveLength(0);
  });

  it('queries history by user', async () => {
    const alice = await revert.history({ table: 'rev_hist', userId: 'alice' });
    expect(alice).toHaveLength(1);
    expect(alice[0]?.newState?.['label']).toBe('alice-row');

    const bob = await revert.history({ table: 'rev_hist', userId: 'bob' });
    expect(bob).toHaveLength(1);
    expect(bob[0]?.newState?.['label']).toBe('bob-row');
  });

  it('queries a specific operation by id', async () => {
    const [first] = await revert.history({ table: 'rev_hist', limit: 1 });
    expect(first).toBeDefined();
    const byQuery = await revert.history({ id: first?.id });
    expect(byQuery).toHaveLength(1);
    expect(byQuery[0]?.id).toBe(first?.id);
    const byGet = await revert.getChange(first?.id ?? '');
    expect(byGet?.id).toBe(first?.id);
    await expect(revert.getChange(randomUUID())).resolves.toBeNull();
  });

  it('marks changes as reverted and filters them with activeOnly', async () => {
    const repo = revert.getHistoryRepository();
    const [target] = await revert.history({ table: 'rev_hist', recordId: 3 });
    expect(target).toBeDefined();

    await repo.markReverted(target!.id, new Date());

    const active = await revert.history({ table: 'rev_hist', activeOnly: true });
    expect(active).toHaveLength(2);
    expect(active.some((c) => c.id === target!.id)).toBe(false);

    const all = await revert.history({ table: 'rev_hist' });
    const reverted = all.find((c) => c.id === target!.id);
    expect(reverted?.revertedAt).toBeInstanceOf(Date);

    // markReverted is idempotent for already-reverted changes.
    await repo.markReverted(target!.id, new Date(Date.now() + 1000));
    const again = await revert.getChange(target!.id);
    expect(again?.revertedAt?.getTime()).toBe(reverted?.revertedAt?.getTime());
  });

  it('persists and restores ChangeSets', async () => {
    const id = randomUUID();
    const changeIds = [randomUUID(), randomUUID()];
    await revert.saveChangeSet({
      id,
      label: 'checkout flow',
      createdAt: new Date(),
      changeIds,
    });
    const found = await revert.findChangeSet(id);
    expect(found).not.toBeNull();
    expect(found?.id).toBe(id);
    expect(found?.label).toBe('checkout flow');
    expect(found?.changeIds).toEqual(changeIds);
    expect(found?.createdAt).toBeInstanceOf(Date);
    await expect(revert.findChangeSet(randomUUID())).resolves.toBeNull();

    // Changes can be linked to a changeset and filtered by it.
    const linked = makeChange({ changesetId: id, table: 'rev_limit', schema: SCHEMA });
    await revert.getHistoryRepository().save(linked);
    const bySet = await revert.history({ changesetId: id });
    expect(bySet).toHaveLength(1);
    expect(bySet[0]?.id).toBe(linked.id);
  });

  it('applies the default limit of 100 and honors explicit limit/offset', async () => {
    const repo = revert.getHistoryRepository();
    await revert
      .getDriver()
      .execute('DELETE FROM `revertdb`.`changes` WHERE `schema_name` = ? AND `table_name` = ?', [
        SCHEMA,
        'rev_limit',
      ]);
    const bulk: Change[] = [];
    for (let i = 0; i < 105; i += 1) {
      bulk.push(makeChange({ primaryKey: { id: i }, newState: { id: i, label: `row ${i}` } }));
    }
    await repo.saveMany(bulk);

    const defaultPage = await revert.history({ table: 'rev_limit' });
    expect(defaultPage).toHaveLength(100);

    const all = await revert.history({ table: 'rev_limit', limit: 200 });
    expect(all).toHaveLength(105);

    const page1 = await revert.history({ table: 'rev_limit', limit: 10, offset: 0 });
    const page2 = await revert.history({ table: 'rev_limit', limit: 10, offset: 10 });
    expect(page1).toHaveLength(10);
    expect(page2).toHaveLength(10);
    const page1Ids = new Set(page1.map((c) => c.id));
    expect(page2.some((c) => page1Ids.has(c.id))).toBe(false);
  });

  it('rejects invalid query arguments', async () => {
    await expect(revert.history({ limit: -1 })).rejects.toThrow(ValidationError);
    await expect(revert.history({ limit: 1.5 })).rejects.toThrow(ValidationError);
    await expect(revert.history({ offset: -2 })).rejects.toThrow(ValidationError);
    await expect(revert.history({ recordId: 1 })).rejects.toThrow(ValidationError);
    await expect(revert.history({ table: 'ghost_table', recordId: 7 })).rejects.toThrow(
      TrackingError,
    );
  });

  it('findLast returns the most recent change', async () => {
    const repo = revert.getHistoryRepository();
    const last = await repo.findLast('rev_limit');
    expect(last).not.toBeNull();
    const all = await revert.history({ table: 'rev_limit', limit: 200 });
    expect(last?.id).toBe(all[0]?.id);
    await expect(repo.findLast()).resolves.not.toBeNull();
  });
});
