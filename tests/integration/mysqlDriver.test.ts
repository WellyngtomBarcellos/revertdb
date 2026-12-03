import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { RevertDB } from '../../src/core/RevertDB';
import { ConnectionError } from '../../src/exceptions/ConnectionError';
import { QueryError } from '../../src/exceptions/QueryError';
import { isMySQLAvailable, testConnection } from '../helpers/testDatabase';

const available = await isMySQLAvailable();

describe.skipIf(!available)('MySQLDriver (integration)', () => {
  const revert = new RevertDB({ driver: 'mysql', connection: testConnection });

  beforeAll(async () => {
    await revert.connect();
    const driver = revert.getDriver();
    await driver.query('DROP TABLE IF EXISTS `phase1_smoke`');
    await driver.query(
      'CREATE TABLE `phase1_smoke` (' +
        '`id` INT NOT NULL AUTO_INCREMENT, ' +
        '`name` VARCHAR(64) NOT NULL, ' +
        'PRIMARY KEY (`id`)' +
        ') ENGINE=InnoDB',
    );
  });

  afterAll(async () => {
    await revert
      .getDriver()
      .query('DROP TABLE IF EXISTS `phase1_smoke`')
      .catch(() => undefined);
    await revert.disconnect();
  });

  it('reports connected state', () => {
    expect(revert.isConnected()).toBe(true);
  });

  it('runs a simple query with parameters', async () => {
    const result = await revert.getDriver().query<{ one: number }>('SELECT 1 AS `one`');
    expect(result.rows).toEqual([{ one: 1 }]);
  });

  it('inserts, reads and deletes with affectedRows/insertId', async () => {
    const driver = revert.getDriver();
    const inserted = await driver.query('INSERT INTO `phase1_smoke` (`name`) VALUES (?)', [
      'alpha',
    ]);
    expect(inserted.affectedRows).toBe(1);
    expect(inserted.insertId).toBeGreaterThan(0);

    const read = await driver.query<{ id: number; name: string }>(
      'SELECT `id`, `name` FROM `phase1_smoke` WHERE `name` = ?',
      ['alpha'],
    );
    expect(read.rows).toHaveLength(1);

    const deleted = await driver.query('DELETE FROM `phase1_smoke` WHERE `name` = ?', ['alpha']);
    expect(deleted.affectedRows).toBe(1);
  });

  it('commits transactions', async () => {
    const driver = revert.getDriver();
    await driver.transaction(async (tx) => {
      await tx.query('INSERT INTO `phase1_smoke` (`name`) VALUES (?)', ['committed']);
    });
    const result = await driver.query<{ n: number }>(
      'SELECT COUNT(*) AS `n` FROM `phase1_smoke` WHERE `name` = ?',
      ['committed'],
    );
    expect(result.rows[0]?.n).toBe(1);
    await driver.query('DELETE FROM `phase1_smoke` WHERE `name` = ?', ['committed']);
  });

  it('rolls back transactions when the callback throws', async () => {
    const driver = revert.getDriver();
    await expect(
      driver.transaction(async (tx) => {
        await tx.query('INSERT INTO `phase1_smoke` (`name`) VALUES (?)', ['rolled-back']);
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');

    const result = await driver.query<{ n: number }>(
      'SELECT COUNT(*) AS `n` FROM `phase1_smoke` WHERE `name` = ?',
      ['rolled-back'],
    );
    expect(result.rows[0]?.n).toBe(0);
  });

  it('keeps transaction statements isolated until commit', async () => {
    const driver = revert.getDriver();
    // Two concurrent transactions on separate connections must not see
    // each other's uncommitted rows.
    const first = driver.transaction(async (tx) => {
      await tx.query('INSERT INTO `phase1_smoke` (`name`) VALUES (?)', ['in-flight']);
      // Give the second transaction a chance to run while we hold the row.
      await new Promise((resolve) => setTimeout(resolve, 100));
      return 'done';
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    const visible = await driver.query<{ n: number }>(
      'SELECT COUNT(*) AS `n` FROM `phase1_smoke` WHERE `name` = ?',
      ['in-flight'],
    );
    expect(visible.rows[0]?.n).toBe(0);
    await expect(first).resolves.toBe('done');

    const afterCommit = await driver.query<{ n: number }>(
      'SELECT COUNT(*) AS `n` FROM `phase1_smoke` WHERE `name` = ?',
      ['in-flight'],
    );
    expect(afterCommit.rows[0]?.n).toBe(1);
    await driver.query('DELETE FROM `phase1_smoke` WHERE `name` = ?', ['in-flight']);
  });

  it('maps MySQL errors to QueryError with errno', async () => {
    await expect(revert.getDriver().query('SELECT * FROM `does_not_exist`')).rejects.toThrow(
      QueryError,
    );
    try {
      await revert.getDriver().query('SELECT * FROM `does_not_exist`');
    } catch (error) {
      expect((error as QueryError).errno).toBe(1146);
    }
  });

  it('throws ConnectionError when used after disconnect', async () => {
    const isolated = new RevertDB({
      driver: 'mysql',
      connection: { ...testConnection, database: 'revertdb_test' },
    });
    await isolated.connect();
    await isolated.disconnect();
    await expect(isolated.getDriver().query('SELECT 1')).rejects.toThrow(ConnectionError);
    // Second disconnect is a no-op.
    await expect(isolated.disconnect()).resolves.toBeUndefined();
  });
});

describe.skipIf(available)('MySQLDriver (integration) — database unavailable', () => {
  it('is skipped: start the test database with npm run test:db:up', () => {
    expect(available).toBe(false);
  });
});
