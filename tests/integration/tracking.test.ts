import { describe, expect, it, beforeAll, afterAll } from 'vitest';

import { RevertDB } from '../../src/core/RevertDB';
import { TableNotFoundError } from '../../src/exceptions/TableNotFoundError';
import { TrackingError } from '../../src/exceptions/TrackingError';
import { ValidationError } from '../../src/exceptions/ValidationError';
import { isMySQLAvailable, testConnection } from '../helpers/testDatabase';

const available = await isMySQLAvailable();
const SCHEMA = testConnection.database ?? 'revertdb_test';

// MySQL UUID() produces RFC 4122 version-1 (time-based) UUIDs.
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

describe.skipIf(!available)('change tracking (integration)', () => {
  const revert = new RevertDB({ driver: 'mysql', connection: testConnection });

  async function countChanges(table: string): Promise<number> {
    const result = await revert
      .getDriver()
      .execute<{ n: number | string }>(
        'SELECT COUNT(*) AS `n` FROM `revertdb`.`changes` WHERE `schema_name` = ? AND `table_name` = ?',
        [SCHEMA, table],
      );
    return Number(result.rows[0]?.n ?? 0);
  }

  async function countTriggers(table: string): Promise<number> {
    const result = await revert
      .getDriver()
      .execute<{ n: number | string }>(
        'SELECT COUNT(*) AS `n` FROM information_schema.`TRIGGERS` ' +
          'WHERE `TRIGGER_SCHEMA` = ? AND `EVENT_OBJECT_TABLE` = ?',
        [SCHEMA, table],
      );
    return Number(result.rows[0]?.n ?? 0);
  }

  beforeAll(async () => {
    await revert.connect();
    const driver = revert.getDriver();
    await driver.query('DROP TABLE IF EXISTS `rev_users`');
    await driver.query('DROP TABLE IF EXISTS `rev_orders`');
    await driver.query('DROP TABLE IF EXISTS `rev_nopk`');
    await driver.query(
      'CREATE TABLE `rev_users` (' +
        '`id` INT NOT NULL AUTO_INCREMENT, ' +
        '`name` VARCHAR(100) NOT NULL, ' +
        '`email` VARCHAR(100) DEFAULT NULL, ' +
        '`balance` DECIMAL(12,2) NOT NULL DEFAULT 0.00, ' +
        '`avatar` LONGBLOB DEFAULT NULL, ' +
        '`prefs` JSON DEFAULT NULL, ' +
        '`flags` BIT(8) DEFAULT NULL, ' +
        '`created_on` DATE DEFAULT NULL, ' +
        'PRIMARY KEY (`id`)' +
        ') ENGINE=InnoDB',
    );
    await driver.query(
      'CREATE TABLE `rev_orders` (' +
        '`order_id` INT NOT NULL, ' +
        '`product_id` INT NOT NULL, ' +
        '`qty` INT NOT NULL, ' +
        'PRIMARY KEY (`order_id`, `product_id`)' +
        ') ENGINE=InnoDB',
    );
    await driver.query('CREATE TABLE `rev_nopk` (`a` INT, `b` INT) ENGINE=InnoDB');

    await revert.track({ tables: ['rev_users', 'rev_orders'] });
    await driver.execute(
      'DELETE FROM `revertdb`.`changes` WHERE `schema_name` = ? AND `table_name` IN (?, ?)',
      [SCHEMA, 'rev_users', 'rev_orders'],
    );
  });

  afterAll(async () => {
    const driver = revert.getDriver();
    await revert.untrack(['rev_users', 'rev_orders']).catch(() => undefined);
    await driver
      .execute(
        'DELETE FROM `revertdb`.`changes` WHERE `schema_name` = ? AND `table_name` IN (?, ?)',
        [SCHEMA, 'rev_users', 'rev_orders'],
      )
      .catch(() => undefined);
    await driver.query('DROP TABLE IF EXISTS `rev_users`').catch(() => undefined);
    await driver.query('DROP TABLE IF EXISTS `rev_orders`').catch(() => undefined);
    await driver.query('DROP TABLE IF EXISTS `rev_nopk`').catch(() => undefined);
    await revert.disconnect();
  });

  describe('install', () => {
    it('installs exactly three triggers per tracked table', async () => {
      expect(await countTriggers('rev_users')).toBe(3);
      expect(await countTriggers('rev_orders')).toBe(3);
    });

    it('registers tracked tables in the registry', async () => {
      const tracked = await revert.listTracked();
      expect(tracked).toContainEqual({ schema: SCHEMA, table: 'rev_users' });
      expect(tracked).toContainEqual({ schema: SCHEMA, table: 'rev_orders' });
      await expect(revert.isTracking('rev_users')).resolves.toBe(true);
      await expect(revert.isTracking('rev_nopk')).resolves.toBe(false);
    });

    it('is idempotent: tracking again keeps exactly three triggers', async () => {
      await revert.track({ tables: ['rev_users'] });
      expect(await countTriggers('rev_users')).toBe(3);
    });
  });

  describe('capture', () => {
    it('captures INSERT with row image, primary key and metadata', async () => {
      await revert
        .getDriver()
        .execute(
          'INSERT INTO `rev_users` (`id`, `name`, `email`, `balance`, `avatar`, `prefs`, `flags`, `created_on`) ' +
            'VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
          [
            1001,
            'Ana',
            null,
            1234.56,
            Buffer.from([0x00, 0xff, 0xfe]),
            JSON.stringify({ theme: 'dark' }),
            170,
            '2026-06-15',
          ],
        );

      const [change] = await revert.history({ table: 'rev_users', recordId: 1001 });
      expect(change).toBeDefined();
      expect(change?.operation).toBe('INSERT');
      expect(change?.schema).toBe(SCHEMA);
      expect(change?.table).toBe('rev_users');
      expect(change?.primaryKey).toEqual({ id: 1001 });
      expect(change?.previousState).toBeNull();
      expect(change?.changesetId).toBeNull();
      expect(change?.revertedAt).toBeNull();

      expect(change?.newState).toEqual({
        id: 1001,
        name: 'Ana',
        email: null,
        balance: '1234.56',
        avatar: 'AP/+',
        prefs: { theme: 'dark' },
        flags: '10101010',
        created_on: '2026-06-15',
      });

      expect(change?.id).toMatch(UUID_RE);
      expect(change?.userId).toContain('@');
      expect(typeof change?.connectionId).toBe('number');
      expect(change?.connectionId).toBeGreaterThan(0);
      expect(change?.timestamp).toBeInstanceOf(Date);
      expect(Math.abs(Date.now() - (change?.timestamp.getTime() ?? 0))).toBeLessThan(30_000);
    });

    it('captures UPDATE with previous and new states', async () => {
      const driver = revert.getDriver();
      await driver.execute('INSERT INTO `rev_users` (`id`, `name`) VALUES (?, ?)', [
        1002,
        'Carlos',
      ]);
      const before = await countChanges('rev_users');
      await driver.execute('UPDATE `rev_users` SET `name` = ? WHERE `id` = ?', ['Roberto', 1002]);

      const changes = await revert.history({ table: 'rev_users', recordId: 1002 });
      expect(changes).toHaveLength(2); // INSERT then UPDATE (newest first)
      const [update, insert] = changes;
      expect(update?.operation).toBe('UPDATE');
      expect(update?.previousState?.['name']).toBe('Carlos');
      expect(update?.newState?.['name']).toBe('Roberto');
      expect(update?.primaryKey).toEqual({ id: 1002 });
      expect(insert?.operation).toBe('INSERT');
      expect(await countChanges('rev_users')).toBe(before + 1);
    });

    it('ignores UPDATE statements that change nothing', async () => {
      const driver = revert.getDriver();
      await driver.execute('INSERT INTO `rev_users` (`id`, `name`) VALUES (?, ?)', [1003, 'Idle']);
      const before = await countChanges('rev_users');
      await driver.execute('UPDATE `rev_users` SET `name` = `name` WHERE `id` = ?', [1003]);
      await driver.execute('UPDATE `rev_users` SET `email` = `email` WHERE `id` = ?', [1003]);
      expect(await countChanges('rev_users')).toBe(before);
    });

    it('captures DELETE with the full previous state', async () => {
      const driver = revert.getDriver();
      await driver.execute('INSERT INTO `rev_users` (`id`, `name`) VALUES (?, ?)', [1004, 'Ghost']);
      await driver.execute('DELETE FROM `rev_users` WHERE `id` = ?', [1004]);

      const changes = await revert.history({ table: 'rev_users', recordId: 1004 });
      expect(changes).toHaveLength(2);
      const [del] = changes;
      expect(del?.operation).toBe('DELETE');
      expect(del?.previousState?.['name']).toBe('Ghost');
      expect(del?.newState).toBeNull();
      expect(del?.primaryKey).toEqual({ id: 1004 });
    });

    it('captures composite primary keys', async () => {
      await revert
        .getDriver()
        .execute(
          'INSERT INTO `rev_orders` (`order_id`, `product_id`, `qty`) VALUES (?, ?, ?)',
          [9001, 9002, 5],
        );
      const [change] = await revert.history({
        table: 'rev_orders',
        recordId: { order_id: 9001, product_id: 9002 },
      });
      expect(change?.primaryKey).toEqual({ order_id: 9001, product_id: 9002 });
      expect(change?.newState).toEqual({ order_id: 9001, product_id: 9002, qty: 5 });
    });

    it('attributes changes to an app-supplied @revertdb_user on the same connection', async () => {
      const driver = revert.getDriver();
      await driver.transaction(async (tx) => {
        await tx.query("SET @revertdb_user = 'alice'");
        await tx.execute('INSERT INTO `rev_users` (`id`, `name`) VALUES (?, ?)', [
          1005,
          'Context User',
        ]);
        await tx.query('SET @revertdb_user = NULL');
      });
      const [change] = await revert.history({ table: 'rev_users', recordId: 1005 });
      expect(change?.userId).toBe('alice');
    });
  });

  describe('transactions', () => {
    it('rolls back history rows together with the DML', async () => {
      const driver = revert.getDriver();
      const before = await countChanges('rev_users');
      await expect(
        driver.transaction(async (tx) => {
          await tx.execute('INSERT INTO `rev_users` (`id`, `name`) VALUES (?, ?)', [
            1099,
            'Doomed',
          ]);
          throw new Error('boom');
        }),
      ).rejects.toThrow('boom');

      expect(await countChanges('rev_users')).toBe(before);
      const rows = await driver.execute<{ n: number | string }>(
        'SELECT COUNT(*) AS `n` FROM `rev_users` WHERE `id` = ?',
        [1099],
      );
      expect(Number(rows.rows[0]?.n)).toBe(0);
    });

    it('keeps history invisible to other connections until commit', async () => {
      const driver = revert.getDriver();
      const before = await countChanges('rev_users');

      const pending = driver.transaction(async (tx) => {
        await tx.execute('INSERT INTO `rev_users` (`id`, `name`) VALUES (?, ?)', [
          1098,
          'In Flight',
        ]);
        await new Promise((resolve) => setTimeout(resolve, 200));
      });
      await new Promise((resolve) => setTimeout(resolve, 60));
      expect(await countChanges('rev_users')).toBe(before);

      await pending;
      expect(await countChanges('rev_users')).toBe(before + 1);

      const [change] = await revert.history({ table: 'rev_users', recordId: 1098 });
      expect(change?.operation).toBe('INSERT');

      await driver.execute('DELETE FROM `rev_users` WHERE `id` = ?', [1098]);
    });
  });

  describe('validation', () => {
    it('rejects SQL-looking table names before touching the database', async () => {
      await expect(revert.track({ tables: ['users; DROP TABLE users'] })).rejects.toThrow(
        ValidationError,
      );
      await expect(revert.track({ tables: ['a.b.c'] })).rejects.toThrow(ValidationError);
      await expect(revert.track({ tables: [] })).rejects.toThrow(ValidationError);
      await expect(revert.track({ tables: 'users' as unknown as string[] })).rejects.toThrow(
        ValidationError,
      );
    });

    it('throws TableNotFoundError for missing tables', async () => {
      await expect(revert.track({ tables: ['does_not_exist'] })).rejects.toThrow(
        TableNotFoundError,
      );
      expect(await countTriggers('does_not_exist')).toBe(0);
    });

    it('throws TrackingError for tables without a primary key', async () => {
      await expect(revert.track({ tables: ['rev_nopk'] })).rejects.toThrow(TrackingError);
      expect(await countTriggers('rev_nopk')).toBe(0);
      await expect(revert.isTracking('rev_nopk')).resolves.toBe(false);
    });

    it('rejects tracking inside the reserved revertdb schema', async () => {
      await expect(revert.track({ tables: ['changes'], schema: 'revertdb' })).rejects.toThrow(
        ValidationError,
      );
      expect(await countTriggers('changes')).toBe(0);
    });
  });

  describe('untrack', () => {
    it('removes triggers and registry entries but preserves history', async () => {
      expect(await countChanges('rev_users')).toBeGreaterThan(0);
      await revert.untrack(['rev_users', 'rev_orders']);

      expect(await countTriggers('rev_users')).toBe(0);
      expect(await countTriggers('rev_orders')).toBe(0);
      await expect(revert.isTracking('rev_users')).resolves.toBe(false);
      await expect(revert.isTracking('rev_orders')).resolves.toBe(false);

      const tracked = await revert.listTracked();
      expect(tracked).not.toContainEqual({ schema: SCHEMA, table: 'rev_users' });
      expect(tracked).not.toContainEqual({ schema: SCHEMA, table: 'rev_orders' });

      expect(await countChanges('rev_users')).toBeGreaterThan(0);
      const history = await revert.history({ table: 'rev_users', limit: 5 });
      expect(history.length).toBeGreaterThan(0);
    });

    it('is idempotent: untracking twice does not fail', async () => {
      await expect(revert.untrack(['rev_users'])).resolves.toBeUndefined();
    });
  });
});
