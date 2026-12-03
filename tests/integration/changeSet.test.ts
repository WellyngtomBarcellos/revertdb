import { randomUUID } from 'node:crypto';

import { describe, expect, it, beforeAll, afterAll } from 'vitest';

import { RevertDB } from '../../src/core/RevertDB';
import { ConflictError } from '../../src/exceptions/ConflictError';
import { UndoNotFoundError } from '../../src/exceptions/UndoNotFoundError';
import type { Change } from '../../src/models/Change';
import { isMySQLAvailable, testConnection } from '../helpers/testDatabase';

const available = await isMySQLAvailable();
const SCHEMA = testConnection.database ?? 'revertdb_test';
const TABLES = ['rev_cs', 'rev_cs_parent', 'rev_cs_child', 'rev_cs_tree', 'rev_cs_u'];

describe.skipIf(!available)('change sets (integration)', () => {
  const revert = new RevertDB({ driver: 'mysql', connection: testConnection });

  async function labelOf(id: number): Promise<string | undefined> {
    const result = await revert
      .getDriver()
      .execute<{ label: string }>('SELECT `label` FROM `rev_cs` WHERE `id` = ?', [id]);
    return result.rows[0]?.label;
  }

  async function countRows(table: string): Promise<number> {
    const result = await revert
      .getDriver()
      .execute<{ n: number | string }>(`SELECT COUNT(*) AS \`n\` FROM \`${table}\``);
    return Number(result.rows[0]?.n ?? 0);
  }

  beforeAll(async () => {
    await revert.connect();
    const driver = revert.getDriver();
    for (const table of TABLES) {
      await driver.query(`DROP TABLE IF EXISTS \`${table}\``);
    }
    await driver.query(
      'CREATE TABLE `rev_cs` (`id` INT NOT NULL, `label` VARCHAR(50), PRIMARY KEY (`id`)) ENGINE=InnoDB',
    );
    await driver.query(
      'CREATE TABLE `rev_cs_parent` (`id` INT NOT NULL, PRIMARY KEY (`id`)) ENGINE=InnoDB',
    );
    await driver.query(
      'CREATE TABLE `rev_cs_child` (' +
        '`id` INT NOT NULL, `parent_id` INT NOT NULL, PRIMARY KEY (`id`), ' +
        'CONSTRAINT `fk_cs_child_parent` FOREIGN KEY (`parent_id`) REFERENCES `rev_cs_parent` (`id`)' +
        ') ENGINE=InnoDB',
    );
    await driver.query(
      'CREATE TABLE `rev_cs_tree` (' +
        '`id` INT NOT NULL, `parent_id` INT NULL, PRIMARY KEY (`id`), ' +
        'CONSTRAINT `fk_cs_tree` FOREIGN KEY (`parent_id`) REFERENCES `rev_cs_tree` (`id`)' +
        ') ENGINE=InnoDB',
    );
    await driver.query(
      'CREATE TABLE `rev_cs_u` (`id` INT NOT NULL, `label` VARCHAR(50), PRIMARY KEY (`id`)) ENGINE=InnoDB',
    );

    await revert.track({ tables: TABLES });
    // Drop history left by previous runs and seal other suites' active
    // changes so this suite starts from a clean slate.
    await driver.execute(
      'DELETE FROM `revertdb`.`changes` WHERE `schema_name` = ? AND `table_name` IN (?, ?, ?, ?, ?)',
      [SCHEMA, ...TABLES],
    );
    await driver.execute(
      'UPDATE `revertdb`.`changes` SET `reverted_at_us` = ' +
        'ROUND(UNIX_TIMESTAMP(NOW(6)) * 1000000) WHERE `reverted_at_us` IS NULL',
    );
  });

  afterAll(async () => {
    for (const table of TABLES) {
      await revert.untrack([table]).catch(() => undefined);
      await revert
        .getDriver()
        .execute('DELETE FROM `revertdb`.`changes` WHERE `schema_name` = ? AND `table_name` = ?', [
          SCHEMA,
          table,
        ])
        .catch(() => undefined);
      await revert
        .getDriver()
        .query(`DROP TABLE IF EXISTS \`${table}\``)
        .catch(() => undefined);
    }
    await revert.disconnect();
  });

  it('groups tagged changes into a change set in capture order', async () => {
    const cs = await revert.runChangeSet('seed', async (tx) => {
      await tx.execute('INSERT INTO `rev_cs` (`id`, `label`) VALUES (?, ?)', [3001, 'a']);
      await tx.execute('UPDATE `rev_cs` SET `label` = ? WHERE `id` = ?', ['b', 3001]);
      await tx.execute('DELETE FROM `rev_cs` WHERE `id` = ?', [3001]);
    });

    expect(cs.label).toBe('seed');
    expect(cs.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(cs.changeIds).toHaveLength(3);

    const tagged = await revert.history({ changesetId: cs.id });
    expect(tagged).toHaveLength(3);
    expect(tagged.every((change) => change.changesetId === cs.id)).toBe(true);
    const operationById = new Map(tagged.map((change) => [change.id, change.operation]));
    expect(cs.changeIds.map((id) => operationById.get(id))).toEqual(['INSERT', 'UPDATE', 'DELETE']);

    const stored = await revert.findChangeSet(cs.id);
    expect(stored?.label).toBe('seed');
    expect(stored?.changeIds).toEqual(cs.changeIds);

    // DML outside any change set stays untagged.
    await revert
      .getDriver()
      .execute('INSERT INTO `rev_cs` (`id`, `label`) VALUES (?, ?)', [3009, 'plain']);
    const plain = await revert.history({ table: 'rev_cs', recordId: 3009 });
    expect(plain[0]?.changesetId).toBeNull();
  });

  it('rolls back DML, captured changes and the change set when the callback throws', async () => {
    const boom = new Error('boom');
    await expect(
      revert.runChangeSet('bad', async (tx) => {
        await tx.execute('INSERT INTO `rev_cs` (`id`, `label`) VALUES (?, ?)', [3002, 'x']);
        throw boom;
      }),
    ).rejects.toBe(boom);

    expect(await labelOf(3002)).toBeUndefined();
    const changes = await revert.history({ table: 'rev_cs', recordId: 3002 });
    expect(changes).toHaveLength(0);
  });

  it('undoes a whole change set atomically, leaving no active changes', async () => {
    await revert
      .getDriver()
      .execute('INSERT INTO `rev_cs` (`id`, `label`) VALUES (?, ?)', [3003, 'v0']);
    const cs = await revert.runChangeSet('mutate', async (tx) => {
      await tx.execute('UPDATE `rev_cs` SET `label` = ? WHERE `id` = ?', ['v1', 3003]);
      await tx.execute('UPDATE `rev_cs` SET `label` = ? WHERE `id` = ?', ['v2', 3003]);
    });

    const previews = await revert.undoChangeSet(cs.id);
    expect(previews).toHaveLength(2);
    expect(previews.every((preview) => preview.canUndo === false)).toBe(true);
    expect(previews.every((preview) => preview.conflict === null)).toBe(true);
    expect(await labelOf(3003)).toBe('v0');

    const changes = await revert.history({ changesetId: cs.id });
    expect(changes).toHaveLength(2); // compensations are not part of the set
    expect(changes.every((change) => change.revertedAt !== null)).toBe(true);

    await expect(revert.undoChangeSet(cs.id)).rejects.toThrow(/no active changes/);
  });

  it('rolls the whole set back when one change conflicts', async () => {
    await revert
      .getDriver()
      .execute('INSERT INTO `rev_cs` (`id`, `label`) VALUES (?, ?)', [3004, 'v0']);
    const cs = await revert.runChangeSet('conflict', async (tx) => {
      await tx.execute('UPDATE `rev_cs` SET `label` = ? WHERE `id` = ?', ['v1', 3004]);
      await tx.execute('UPDATE `rev_cs` SET `label` = ? WHERE `id` = ?', ['v2', 3004]);
    });
    // Diverge the row after the set: the newest change no longer matches.
    await revert
      .getDriver()
      .execute('UPDATE `rev_cs` SET `label` = ? WHERE `id` = ?', ['v3', 3004]);

    const error = await revert.undoChangeSet(cs.id).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ConflictError);
    expect((error as ConflictError).conflict.reason).toBe('STATE_DIVERGED');

    expect(await labelOf(3004)).toBe('v3'); // untouched
    const changes = await revert.history({ changesetId: cs.id });
    expect(changes.every((change) => change.revertedAt === null)).toBe(true); // all still active
  });

  it('skips already-reverted changes so a partial undo can resume', async () => {
    await revert
      .getDriver()
      .execute('INSERT INTO `rev_cs` (`id`, `label`) VALUES (?, ?)', [3005, 'v0']);
    const cs = await revert.runChangeSet('partial', async (tx) => {
      await tx.execute('UPDATE `rev_cs` SET `label` = ? WHERE `id` = ?', ['v1', 3005]);
      await tx.execute('UPDATE `rev_cs` SET `label` = ? WHERE `id` = ?', ['v2', 3005]);
    });
    const [newer, older] = await revert.history({ changesetId: cs.id }); // newest first
    expect(newer).toBeDefined();
    expect(older).toBeDefined();

    await revert.undo(newer!.id); // undo the newest change individually
    expect(await labelOf(3005)).toBe('v1');

    const previews = await revert.undoChangeSet(cs.id);
    expect(previews).toHaveLength(2);
    const byId = new Map(previews.map((preview) => [preview.change.id, preview]));
    expect(byId.get(newer!.id)?.conflict?.reason).toBe('ALREADY_REVERTED');
    expect(byId.get(older!.id)?.conflict).toBeNull();
    expect(byId.get(older!.id)?.canUndo).toBe(false);
    expect(await labelOf(3005)).toBe('v0');
  });

  it('rejects unknown change sets and empty ids', async () => {
    await expect(revert.undoChangeSet(randomUUID())).rejects.toThrow(UndoNotFoundError);
    await expect(revert.undoChangeSet('')).rejects.toThrow(/non-empty string/);
  });

  it('aborts the whole set with UNTRACKED_TABLE when a table stops being tracked', async () => {
    const cs = await revert.runChangeSet('untrack', async (tx) => {
      await tx.execute('INSERT INTO `rev_cs_u` (`id`, `label`) VALUES (?, ?)', [1, 'u']);
    });
    await revert.untrack(['rev_cs_u']);

    const error = await revert.undoChangeSet(cs.id).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ConflictError);
    expect((error as ConflictError).conflict.reason).toBe('UNTRACKED_TABLE');

    expect(await countRows('rev_cs_u')).toBe(1); // nothing mutated
    const changes = await revert.history({ changesetId: cs.id });
    expect(changes.every((change) => change.revertedAt === null)).toBe(true);
  });

  it('undoes a single-statement self-FK insert children-first (equal timestamps)', async () => {
    const cs = await revert.runChangeSet('tree', async (tx) => {
      await tx.execute(
        'INSERT INTO `rev_cs_tree` (`id`, `parent_id`) VALUES (?, ?), (?, ?), (?, ?)',
        [1, null, 2, 1, 3, 2],
      );
    });
    expect(cs.changeIds).toHaveLength(3);

    // One statement => one NOW(6) => every change shares the timestamp, so
    // base order alone (UUIDv1 = insertion order) would delete the parent
    // first and violate the FK; FK ordering must reorder the batch.
    const changes: Change[] = await revert.history({ changesetId: cs.id });
    expect(new Set(changes.map((change) => change.timestamp.getTime())).size).toBe(1);

    const previews = await revert.undoChangeSet(cs.id);
    expect(previews).toHaveLength(3);
    expect(previews.every((preview) => preview.conflict === null)).toBe(true);
    expect(await countRows('rev_cs_tree')).toBe(0);
  });

  it('undoes a cross-table parent/child set in one transaction', async () => {
    const cs = await revert.runChangeSet('family', async (tx) => {
      await tx.execute('INSERT INTO `rev_cs_parent` (`id`) VALUES (?)', [100]);
      await tx.execute(
        'INSERT INTO `rev_cs_child` (`id`, `parent_id`) VALUES (?, ?), (?, ?)',
        [200, 100, 201, 100],
      );
    });
    expect(cs.changeIds).toHaveLength(3);

    const previews = await revert.undoChangeSet(cs.id);
    expect(previews).toHaveLength(3);
    expect(previews.every((preview) => preview.conflict === null)).toBe(true);
    expect(await countRows('rev_cs_child')).toBe(0);
    expect(await countRows('rev_cs_parent')).toBe(0);
  });
});
