import { describe, expect, it, beforeAll, afterAll } from 'vitest';

import { RevertDB } from '../../src/core/RevertDB';
import { ConflictError } from '../../src/exceptions/ConflictError';
import { UndoNotFoundError } from '../../src/exceptions/UndoNotFoundError';
import type { Change, PrimaryKey } from '../../src/models/Change';
import { isMySQLAvailable, testConnection } from '../helpers/testDatabase';

const available = await isMySQLAvailable();
const SCHEMA = testConnection.database ?? 'revertdb_test';

interface UndoRow {
  id: number;
  label: string;
  note: string | null;
  balance: string;
  avatar: Buffer | null;
  prefs: unknown;
  flags: Buffer | null;
  full_name: string | null;
}

describe.skipIf(!available)('undo engine (integration)', () => {
  const revert = new RevertDB({ driver: 'mysql', connection: testConnection });

  async function getRow(id: number): Promise<UndoRow | undefined> {
    const result = await revert
      .getDriver()
      .execute<UndoRow>(
        'SELECT `id`, `label`, `note`, `balance`, `avatar`, `prefs`, `flags`, `full_name` ' +
          'FROM `rev_undo` WHERE `id` = ?',
        [id],
      );
    return result.rows[0];
  }

  async function rowExists(id: number): Promise<boolean> {
    const result = await revert
      .getDriver()
      .execute<{ n: number | string }>('SELECT COUNT(*) AS `n` FROM `rev_undo` WHERE `id` = ?', [
        id,
      ]);
    return Number(result.rows[0]?.n ?? 0) > 0;
  }

  async function changesFor(table: string, recordId: PrimaryKey): Promise<Change[]> {
    return revert.history({ table, recordId });
  }

  async function findChange(
    table: string,
    recordId: PrimaryKey,
    operation: Change['operation'],
  ): Promise<Change> {
    const changes = await changesFor(table, recordId);
    // Prefer the user-initiated (still active) change: undo() records a
    // compensation change with the inverse operation, already reverted.
    const match =
      changes.find((c) => c.operation === operation && c.revertedAt === null) ??
      changes.find((c) => c.operation === operation);
    expect(match, `expected a captured ${operation} for ${table}`).toBeDefined();
    return match!;
  }

  beforeAll(async () => {
    await revert.connect();
    const driver = revert.getDriver();
    for (const table of ['rev_undo', 'rev_undo_c', 'rev_undo_u', 'rev_undo_m']) {
      await driver.query(`DROP TABLE IF EXISTS \`${table}\``);
    }
    await driver.query(
      'CREATE TABLE `rev_undo` (' +
        '`id` INT NOT NULL AUTO_INCREMENT, ' +
        '`label` VARCHAR(100) NOT NULL, ' +
        '`note` TEXT DEFAULT NULL, ' +
        '`balance` DECIMAL(12,2) NOT NULL DEFAULT 0.00, ' +
        '`avatar` LONGBLOB DEFAULT NULL, ' +
        '`prefs` JSON DEFAULT NULL, ' +
        '`flags` BIT(8) DEFAULT NULL, ' +
        '`created_on` DATE DEFAULT NULL, ' +
        "`full_name` VARCHAR(200) GENERATED ALWAYS AS (concat(`label`, ' x')) VIRTUAL, " +
        'PRIMARY KEY (`id`)' +
        ') ENGINE=InnoDB',
    );
    await driver.query(
      'CREATE TABLE `rev_undo_c` (' +
        '`tenant` VARCHAR(36) NOT NULL, ' +
        '`id` INT NOT NULL, ' +
        '`qty` INT NOT NULL, ' +
        'PRIMARY KEY (`tenant`, `id`)' +
        ') ENGINE=InnoDB',
    );
    await driver.query(
      'CREATE TABLE `rev_undo_u` (`id` INT NOT NULL, `label` VARCHAR(50), PRIMARY KEY (`id`)) ENGINE=InnoDB',
    );
    await driver.query(
      'CREATE TABLE `rev_undo_m` (`id` INT NOT NULL, `label` VARCHAR(50), PRIMARY KEY (`id`)) ENGINE=InnoDB',
    );

    await revert.track({ tables: ['rev_undo', 'rev_undo_c'] });
    await driver.execute(
      'DELETE FROM `revertdb`.`changes` WHERE `schema_name` = ? AND `table_name` IN (?, ?, ?, ?)',
      [SCHEMA, 'rev_undo', 'rev_undo_c', 'rev_undo_u', 'rev_undo_m'],
    );
    // Seal changes left active by other suites so undoLast() in this suite
    // only ever targets changes created below.
    await driver.execute(
      'UPDATE `revertdb`.`changes` SET `reverted_at_us` = ' +
        'ROUND(UNIX_TIMESTAMP(NOW(6)) * 1000000) WHERE `reverted_at_us` IS NULL',
    );
  });

  afterAll(async () => {
    const driver = revert.getDriver();
    await revert
      .untrack(['rev_undo', 'rev_undo_c', 'rev_undo_u', 'rev_undo_m'])
      .catch(() => undefined);
    await driver
      .execute(
        'DELETE FROM `revertdb`.`changes` WHERE `schema_name` = ? AND `table_name` IN (?, ?, ?, ?)',
        [SCHEMA, 'rev_undo', 'rev_undo_c', 'rev_undo_u', 'rev_undo_m'],
      )
      .catch(() => undefined);
    for (const table of ['rev_undo', 'rev_undo_c', 'rev_undo_u', 'rev_undo_m']) {
      await driver.query(`DROP TABLE IF EXISTS \`${table}\``).catch(() => undefined);
    }
    await revert.disconnect();
  });

  it('previews and undoes an INSERT, reverting the compensation too', async () => {
    const driver = revert.getDriver();
    await driver.execute(
      'INSERT INTO `rev_undo` (`id`, `label`, `note`, `balance`, `avatar`, `prefs`, `flags`, `created_on`) ' +
        'VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      [
        2001,
        'A',
        'note-a',
        10.5,
        Buffer.from([1, 2, 3]),
        JSON.stringify({ theme: 'dark' }),
        170,
        '2026-01-01',
      ],
    );
    const insert = await findChange('rev_undo', 2001, 'INSERT');

    const preview = await revert.preview(insert.id);
    expect(preview.canUndo).toBe(true);
    expect(preview.conflict).toBeNull();
    expect(preview.compensatingAction).toBe('DELETE');
    expect(preview.currentState?.['label']).toBe('A');
    expect(preview.currentState?.['flags']).toBe('10101010');
    expect(preview.currentState?.['balance']).toBe('10.50');
    expect(preview.stateAfterUndo).toBeNull();
    // Preview must not mutate anything.
    expect(await rowExists(2001)).toBe(true);

    const result = await revert.undo(insert.id);
    expect(result.conflict).toBeNull();
    expect(result.canUndo).toBe(false);
    expect(await rowExists(2001)).toBe(false);

    const stored = await revert.getChange(insert.id);
    expect(stored?.revertedAt).toBeInstanceOf(Date);

    // The DELETE recorded by the trigger during the undo is marked reverted
    // as well, so active history only contains user-initiated changes.
    const all = await changesFor('rev_undo', 2001);
    expect(all).toHaveLength(2);
    expect(all.every((c) => c.revertedAt !== null)).toBe(true);
  });

  it('undoes an UPDATE back to the previous state (generated column recomputes)', async () => {
    const driver = revert.getDriver();
    await driver.execute('INSERT INTO `rev_undo` (`id`, `label`, `note`) VALUES (?, ?, ?)', [
      2002,
      'before',
      'n1',
    ]);
    await driver.execute('UPDATE `rev_undo` SET `label` = ?, `note` = ? WHERE `id` = ?', [
      'after',
      'n2',
      2002,
    ]);

    const update = await findChange('rev_undo', 2002, 'UPDATE');
    const preview = await revert.preview(update.id);
    expect(preview.compensatingAction).toBe('UPDATE');
    expect(preview.stateAfterUndo?.['label']).toBe('before');
    expect(preview.stateAfterUndo?.['note']).toBe('n1');

    await revert.undo(update.id);
    const row = await getRow(2002);
    expect(row?.label).toBe('before');
    expect(row?.note).toBe('n1');
    expect(row?.full_name).toBe('before x');

    const after = await changesFor('rev_undo', 2002);
    expect(after.filter((c) => c.revertedAt === null)).toHaveLength(1); // the INSERT

    const insert = await findChange('rev_undo', 2002, 'INSERT');
    await revert.undo(insert.id);
    expect(await rowExists(2002)).toBe(false);
  });

  it('undoes a DELETE, restoring every encoded column', async () => {
    const driver = revert.getDriver();
    await driver.execute(
      'INSERT INTO `rev_undo` (`id`, `label`, `balance`, `avatar`, `prefs`, `flags`, `created_on`) ' +
        'VALUES (?, ?, ?, ?, ?, ?, ?)',
      [
        2003,
        'keep',
        1234.56,
        Buffer.from([0, 255, 254]),
        JSON.stringify({ a: 1 }),
        170,
        '2026-06-15',
      ],
    );
    await driver.execute('DELETE FROM `rev_undo` WHERE `id` = ?', [2003]);

    const del = await findChange('rev_undo', 2003, 'DELETE');
    const preview = await revert.preview(del.id);
    expect(preview.compensatingAction).toBe('INSERT');
    expect(preview.canUndo).toBe(true);
    expect(preview.currentState).toBeNull();
    expect(preview.stateAfterUndo?.['label']).toBe('keep');

    await revert.undo(del.id);
    const row = await getRow(2003);
    expect(row?.label).toBe('keep');
    expect(row?.balance).toBe('1234.56');
    expect(row?.avatar).toEqual(Buffer.from([0, 255, 254]));
    expect(row?.prefs).toEqual({ a: 1 });
    expect(row?.flags).toEqual(Buffer.from([170]));
    expect(row?.full_name).toBe('keep x');

    const insert = await findChange('rev_undo', 2003, 'INSERT');
    await revert.undo(insert.id);
    expect(await rowExists(2003)).toBe(false);
  });

  it('refuses to undo past newer changes and supports undoing the chain', async () => {
    const driver = revert.getDriver();
    await driver.execute('INSERT INTO `rev_undo` (`id`, `label`) VALUES (?, ?)', [2004, 'v0']);
    for (const label of ['v1', 'v2', 'v3']) {
      await driver.execute('UPDATE `rev_undo` SET `label` = ? WHERE `id` = ?', [label, 2004]);
    }

    const changes = await changesFor('rev_undo', 2004);
    const updateWithLabel = (label: string): Change => {
      const match = changes.find(
        (c) => c.operation === 'UPDATE' && c.newState?.['label'] === label,
      );
      expect(match, `expected UPDATE capturing ${label}`).toBeDefined();
      return match!;
    };
    const u1 = updateWithLabel('v1');
    const u2 = updateWithLabel('v2');
    const u3 = updateWithLabel('v3');
    const insert = changes.find((c) => c.operation === 'INSERT')!;

    // The row is at v3: undoing the v1 update would discard v2 and v3.
    const error = await revert.undo(u1.id).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ConflictError);
    const conflict = (error as ConflictError).conflict;
    expect(conflict.reason).toBe('STATE_DIVERGED');
    expect(conflict.changedColumns).toContain('label');
    expect(await getRow(2004)).toMatchObject({ label: 'v3' });
    expect((await revert.getChange(u1.id))?.revertedAt).toBeNull();

    // Nothing was mutated by the failed undo; the chain unwinds in order.
    await revert.undo(u3.id);
    expect((await getRow(2004))?.label).toBe('v2');
    await revert.undo(u2.id);
    expect((await getRow(2004))?.label).toBe('v1');
    await revert.undo(u1.id);
    expect((await getRow(2004))?.label).toBe('v0');
    await revert.undo(insert.id);
    expect(await rowExists(2004)).toBe(false);

    const after = await changesFor('rev_undo', 2004);
    expect(after.every((c) => c.revertedAt !== null)).toBe(true);
  });

  it('undoLast reverts the newest active change, repeatedly', async () => {
    const driver = revert.getDriver();
    await driver.execute('INSERT INTO `rev_undo` (`id`, `label`) VALUES (?, ?)', [2005, 'x']);
    await driver.execute('UPDATE `rev_undo` SET `label` = ? WHERE `id` = ?', ['y', 2005]);

    const first = await revert.undoLast();
    expect(first.change.operation).toBe('UPDATE');
    expect((await getRow(2005))?.label).toBe('x');

    const second = await revert.undoLast();
    expect(second.change.operation).toBe('INSERT');
    expect(await rowExists(2005)).toBe(false);

    const after = await changesFor('rev_undo', 2005);
    expect(after.every((c) => c.revertedAt !== null)).toBe(true);
  });

  it('rejects undoing the same change twice with ALREADY_REVERTED', async () => {
    const driver = revert.getDriver();
    await driver.execute('INSERT INTO `rev_undo` (`id`, `label`) VALUES (?, ?)', [2006, 'once']);
    const insert = await findChange('rev_undo', 2006, 'INSERT');

    await revert.undo(insert.id);
    const error = await revert.undo(insert.id).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ConflictError);
    expect((error as ConflictError).conflict.reason).toBe('ALREADY_REVERTED');
    await expect(revert.undoLast()).rejects.toThrow(UndoNotFoundError);
  });

  it('rejects undoing an INSERT whose row was removed afterwards', async () => {
    const driver = revert.getDriver();
    await driver.execute('INSERT INTO `rev_undo` (`id`, `label`) VALUES (?, ?)', [2007, 'gone']);
    const insert = await findChange('rev_undo', 2007, 'INSERT');
    await driver.execute('DELETE FROM `rev_undo` WHERE `id` = ?', [2007]);

    const error = await revert.undo(insert.id).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ConflictError);
    expect((error as ConflictError).conflict.reason).toBe('ROW_MISSING');
    expect((await revert.getChange(insert.id))?.revertedAt).toBeNull();

    // Undo the manual DELETE (row comes back), then the INSERT cleanly.
    const del = await findChange('rev_undo', 2007, 'DELETE');
    await revert.undo(del.id);
    expect(await rowExists(2007)).toBe(true);
    await revert.undo(insert.id);
    expect(await rowExists(2007)).toBe(false);
  });

  it('rejects undoing a DELETE whose row was re-created, unless forced', async () => {
    const driver = revert.getDriver();
    await driver.execute('INSERT INTO `rev_undo` (`id`, `label`) VALUES (?, ?)', [2008, 'orig']);
    await driver.execute('DELETE FROM `rev_undo` WHERE `id` = ?', [2008]);
    const del = await findChange('rev_undo', 2008, 'DELETE');
    await driver.execute('INSERT INTO `rev_undo` (`id`, `label`) VALUES (?, ?)', [
      2008,
      'injected',
    ]);

    const error = await revert.undo(del.id).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ConflictError);
    expect((error as ConflictError).conflict.reason).toBe('ROW_EXISTS');
    expect((await getRow(2008))?.label).toBe('injected'); // untouched

    await revert.undo(del.id, { strategy: 'force' });
    expect((await getRow(2008))?.label).toBe('orig'); // converged to previousState

    const changes = await changesFor('rev_undo', 2008);
    const insert = changes.find(
      (c) => c.operation === 'INSERT' && c.newState?.['label'] === 'orig',
    )!;
    await revert.undo(insert.id);
    expect(await rowExists(2008)).toBe(false);
  });

  it('only forces a diverged UPDATE when the caller opts in', async () => {
    const driver = revert.getDriver();
    await driver.execute('INSERT INTO `rev_undo` (`id`, `label`) VALUES (?, ?)', [2009, 'p']);
    await driver.execute('UPDATE `rev_undo` SET `label` = ? WHERE `id` = ?', ['q', 2009]);
    const update = await findChange('rev_undo', 2009, 'UPDATE');
    await driver.execute('UPDATE `rev_undo` SET `label` = ? WHERE `id` = ?', ['r', 2009]);

    const error = await revert.undo(update.id).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ConflictError);
    expect((error as ConflictError).conflict.reason).toBe('STATE_DIVERGED');
    expect((await getRow(2009))?.label).toBe('r');

    await revert.undo(update.id, { strategy: 'force' });
    expect((await getRow(2009))?.label).toBe('p'); // previousState wins

    const insert = await findChange('rev_undo', 2009, 'INSERT');
    await revert.undo(insert.id);
    expect(await rowExists(2009)).toBe(false);
  });

  it('undoes changes on composite primary keys', async () => {
    const driver = revert.getDriver();
    const pk = { tenant: 'acme', id: 1 };
    await driver.execute('INSERT INTO `rev_undo_c` (`tenant`, `id`, `qty`) VALUES (?, ?, ?)', [
      'acme',
      1,
      5,
    ]);
    await driver.execute('UPDATE `rev_undo_c` SET `qty` = ? WHERE `tenant` = ? AND `id` = ?', [
      9,
      'acme',
      1,
    ]);
    await driver.execute('DELETE FROM `rev_undo_c` WHERE `tenant` = ? AND `id` = ?', ['acme', 1]);

    const del = await findChange('rev_undo_c', pk, 'DELETE');
    await revert.undo(del.id);
    const update = await findChange('rev_undo_c', pk, 'UPDATE');
    await revert.undo(update.id);
    const insert = await findChange('rev_undo_c', pk, 'INSERT');
    await revert.undo(insert.id);

    const remaining = await driver.execute<{ n: number | string }>(
      'SELECT COUNT(*) AS `n` FROM `rev_undo_c` WHERE `tenant` = ? AND `id` = ?',
      ['acme', 1],
    );
    expect(Number(remaining.rows[0]?.n)).toBe(0);
  });

  it('restores a changed primary key', async () => {
    const driver = revert.getDriver();
    await driver.execute('INSERT INTO `rev_undo` (`id`, `label`) VALUES (?, ?)', [2010, 'pk']);
    await driver.execute('UPDATE `rev_undo` SET `id` = ? WHERE `id` = ?', [2011, 2010]);

    const update = await findChange('rev_undo', 2011, 'UPDATE');
    expect(update.primaryKey).toEqual({ id: 2011 });
    await revert.undo(update.id);

    expect(await rowExists(2011)).toBe(false);
    expect(await rowExists(2010)).toBe(true);
    expect((await getRow(2010))?.label).toBe('pk');

    const insert = await findChange('rev_undo', 2010, 'INSERT');
    await revert.undo(insert.id);
    expect(await rowExists(2010)).toBe(false);
  });

  it('reports UNTRACKED_TABLE after the table stops being tracked', async () => {
    const driver = revert.getDriver();
    await revert.track({ tables: ['rev_undo_u'] });
    await driver.execute('INSERT INTO `rev_undo_u` (`id`, `label`) VALUES (?, ?)', [1, 'u']);
    const insert = await findChange('rev_undo_u', 1, 'INSERT');
    await revert.untrack(['rev_undo_u']);

    const error = await revert.undo(insert.id).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ConflictError);
    expect((error as ConflictError).conflict.reason).toBe('UNTRACKED_TABLE');

    const preview = await revert.preview(insert.id);
    expect(preview.canUndo).toBe(false);
    expect(preview.conflict?.reason).toBe('UNTRACKED_TABLE');
    expect(preview.currentState).toBeNull();
  });

  it('reports TABLE_MISSING after the table is dropped', async () => {
    const driver = revert.getDriver();
    await revert.track({ tables: ['rev_undo_m'] });
    await driver.execute('INSERT INTO `rev_undo_m` (`id`, `label`) VALUES (?, ?)', [1, 'm']);
    const insert = await findChange('rev_undo_m', 1, 'INSERT');
    await driver.query('DROP TABLE `rev_undo_m`');

    const error = await revert.undo(insert.id).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ConflictError);
    expect((error as ConflictError).conflict.reason).toBe('TABLE_MISSING');

    const preview = await revert.preview(insert.id);
    expect(preview.canUndo).toBe(false);
    expect(preview.conflict?.reason).toBe('TABLE_MISSING');
  });
});
