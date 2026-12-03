import { describe, expect, it } from 'vitest';

import { ValidationError } from '../../src/exceptions/ValidationError';
import type { TableMetadata } from '../../src/models/TableMetadata';
import {
  buildCreateTriggerStatements,
  buildDropTriggerStatements,
  triggerName,
} from '../../src/tracking/ChangeCapture';

const usersMeta: TableMetadata = {
  schema: 'app',
  table: 'users',
  columns: [
    {
      name: 'id',
      dataType: 'int',
      columnType: 'int NOT NULL AUTO_INCREMENT',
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
    {
      name: 'balance',
      dataType: 'decimal',
      columnType: 'decimal(12,2)',
      isNullable: false,
      isGenerated: false,
      isAutoIncrement: false,
    },
    {
      name: 'avatar',
      dataType: 'longblob',
      columnType: 'longblob',
      isNullable: true,
      isGenerated: false,
      isAutoIncrement: false,
    },
    {
      name: 'flags',
      dataType: 'bit',
      columnType: 'bit(8)',
      isNullable: true,
      isGenerated: false,
      isAutoIncrement: false,
    },
    {
      name: 'prefs',
      dataType: 'json',
      columnType: 'json',
      isNullable: true,
      isGenerated: false,
      isAutoIncrement: false,
    },
  ],
  primaryKey: ['id'],
};

describe('triggerName', () => {
  it('uses the conventional short name when it fits', () => {
    expect(triggerName('INSERT', 'users')).toBe('revertdb_ai_users');
    expect(triggerName('UPDATE', 'users')).toBe('revertdb_au_users');
    expect(triggerName('DELETE', 'users')).toBe('revertdb_ad_users');
  });

  it('never exceeds 64 characters and stays deterministic for long tables', () => {
    const longTable = 'a'.repeat(70);
    const name1 = triggerName('INSERT', longTable);
    const name2 = triggerName('INSERT', longTable);
    expect(name1.length).toBeLessThanOrEqual(64);
    expect(name1).toBe(name2);
    expect(name1.startsWith('revertdb_ai_')).toBe(true);
    // Different long tables sharing a prefix must not collide.
    const other = `${'a'.repeat(69)}b`;
    expect(triggerName('INSERT', other)).not.toBe(name1);
  });
});

describe('buildCreateTriggerStatements', () => {
  const [insertSql, updateSql, deleteSql] = buildCreateTriggerStatements(usersMeta);

  it('builds one statement per DML operation', () => {
    expect(buildCreateTriggerStatements(usersMeta)).toHaveLength(3);
  });

  it('creates the INSERT trigger on the qualified table', () => {
    expect(insertSql).toContain('CREATE TRIGGER `revertdb_ai_users`');
    expect(insertSql).toContain('AFTER INSERT ON `app`.`users` FOR EACH ROW');
    expect(insertSql).toContain("'INSERT'");
    expect(insertSql).toContain('NULL'); // previous_state
  });

  it('serializes row images with the correct encodings', () => {
    for (const sql of [insertSql, updateSql]) {
      expect(sql).toContain('TO_BASE64(NEW.`avatar`)');
      expect(sql).toContain('BIN(NEW.`flags`)');
      expect(sql).toContain('CAST(NEW.`balance` AS CHAR)');
      expect(sql).toContain('NEW.`prefs`');
    }
    for (const sql of [updateSql, deleteSql]) {
      expect(sql).toContain('TO_BASE64(OLD.`avatar`)');
      expect(sql).toContain('BIN(OLD.`flags`)');
      expect(sql).toContain('CAST(OLD.`balance` AS CHAR)');
      expect(sql).toContain('OLD.`prefs`');
    }
    // INSERT has no previous state — no OLD references at all.
    expect(insertSql).not.toContain('OLD.');
  });

  it('captures only the primary key in primary_key', () => {
    expect(insertSql).toContain("JSON_OBJECT('id', NEW.`id`), 'INSERT'");
    // Full row image (6 columns) appears as a separate JSON_OBJECT.
    expect(insertSql).toContain("JSON_OBJECT('id', NEW.`id`, 'name', NEW.`name`");
  });

  it('records time, user and process context', () => {
    for (const sql of [insertSql, updateSql, deleteSql]) {
      expect(sql).toContain('UUID()');
      expect(sql).toContain('ROUND(UNIX_TIMESTAMP(NOW(6)) * 1000000)');
      expect(sql).toContain('UTC_TIMESTAMP(6)');
      expect(sql).toContain('IFNULL(@revertdb_user, CURRENT_USER())');
      expect(sql).toContain('CONNECTION_ID()');
      expect(sql).toContain('@revertdb_changeset_id');
      expect(sql).toContain("'app'");
      expect(sql).toContain("'users'");
    }
  });

  it('guards the UPDATE trigger against no-op updates', () => {
    expect(updateSql).toContain('AFTER UPDATE ON `app`.`users` FOR EACH ROW BEGIN');
    expect(updateSql).toContain('IF NOT (');
    expect(updateSql).toContain('OLD.`id` <=> NEW.`id`');
    expect(updateSql).toContain('OLD.`name` <=> NEW.`name`');
    expect(updateSql).toContain('OLD.`prefs` <=> NEW.`prefs`');
    expect(updateSql).toContain('END IF; END');
    expect(updateSql).toContain("'UPDATE'");
    // previous_state = OLD image, new_state = NEW image
    expect(updateSql).toContain("JSON_OBJECT('id', OLD.`id`, 'name', OLD.`name`");
  });

  it('captures OLD state and NULL new_state on DELETE', () => {
    expect(deleteSql).toContain('AFTER DELETE ON `app`.`users` FOR EACH ROW');
    expect(deleteSql).toContain("'DELETE'");
    expect(deleteSql).toContain("JSON_OBJECT('id', OLD.`id`, 'name', OLD.`name`");
    expect(deleteSql).toContain('TO_BASE64(OLD.`avatar`)');
  });

  it('uses OLD for the primary key on DELETE', () => {
    expect(deleteSql).toContain("JSON_OBJECT('id', OLD.`id`), 'DELETE'");
  });

  it('supports composite primary keys', () => {
    const meta: TableMetadata = {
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
        {
          name: 'qty',
          dataType: 'int',
          columnType: 'int',
          isNullable: false,
          isGenerated: false,
          isAutoIncrement: false,
        },
      ],
      primaryKey: ['order_id', 'product_id'],
    };
    const [sql] = buildCreateTriggerStatements(meta);
    expect(sql).toContain(
      "JSON_OBJECT('order_id', NEW.`order_id`, 'product_id', NEW.`product_id`), 'INSERT'",
    );
    expect(sql).not.toContain("'qty', NEW.`qty`), 'INSERT'"); // qty not part of PK json
  });

  it('rejects invalid identifiers before any SQL is produced', () => {
    const bad: TableMetadata = { ...usersMeta, table: 'users; DROP TABLE users' };
    expect(() => buildCreateTriggerStatements(bad)).toThrow(ValidationError);
    const badColumn: TableMetadata = {
      ...usersMeta,
      columns: [{ ...usersMeta.columns[0]!, name: 'x`y' }],
    };
    expect(() => buildCreateTriggerStatements(badColumn)).toThrow(ValidationError);
  });

  it('rejects tables without a primary key', () => {
    const noPk: TableMetadata = { ...usersMeta, primaryKey: [] };
    expect(() => buildCreateTriggerStatements(noPk)).toThrow(ValidationError);
  });

  it('references a primary key column missing from the column list', () => {
    const broken: TableMetadata = { ...usersMeta, primaryKey: ['ghost'] };
    expect(() => buildCreateTriggerStatements(broken)).toThrow(ValidationError);
  });
});

describe('buildDropTriggerStatements', () => {
  it('builds three idempotent drops with schema qualification', () => {
    const statements = buildDropTriggerStatements('app', 'users');
    expect(statements).toEqual([
      'DROP TRIGGER IF EXISTS `app`.`revertdb_ai_users`',
      'DROP TRIGGER IF EXISTS `app`.`revertdb_au_users`',
      'DROP TRIGGER IF EXISTS `app`.`revertdb_ad_users`',
    ]);
  });

  it('rejects invalid identifiers', () => {
    expect(() => buildDropTriggerStatements('app', 'bad name')).toThrow(ValidationError);
    expect(() => buildDropTriggerStatements('a; b', 'users')).toThrow(ValidationError);
  });
});
