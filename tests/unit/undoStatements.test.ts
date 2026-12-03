import { describe, expect, it } from 'vitest';

import { ValidationError } from '../../src/exceptions/ValidationError';
import type { Change } from '../../src/models/Change';
import type { TableMetadata } from '../../src/models/TableMetadata';
import {
  buildCompensation,
  buildStateReadSql,
  primaryKeyParams,
  toSqlParam,
} from '../../src/undo/statements';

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
    {
      name: 'flags',
      dataType: 'bit',
      columnType: 'bit(8)',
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
      name: 'balance',
      dataType: 'decimal',
      columnType: 'decimal(12,2)',
      isNullable: false,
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
    {
      name: 'full_name',
      dataType: 'varchar',
      columnType: 'varchar(200)',
      isNullable: true,
      isGenerated: true,
      isAutoIncrement: false,
    },
  ],
  primaryKey: ['id'],
};

const oldRow = {
  id: 1,
  name: 'Ana',
  flags: '10101010',
  avatar: 'AP/+',
  balance: '1234.56',
  prefs: { theme: 'dark' },
  full_name: 'Ana Complete',
};

function change(overrides: Partial<Change> = {}): Change {
  return {
    id: 'c1',
    changesetId: null,
    schema: 'app',
    table: 'users',
    primaryKey: 1,
    operation: 'UPDATE',
    previousState: oldRow,
    newState: { ...oldRow, name: 'Beatriz' },
    timestamp: new Date(),
    userId: null,
    connectionId: null,
    revertedAt: null,
    ...overrides,
  };
}

describe('toSqlParam', () => {
  const column = (name: string) => meta.columns.find((c) => c.name === name)!;

  it('passes null through for every encoding', () => {
    expect(toSqlParam(null, column('name'))).toBeNull();
    expect(toSqlParam(null, column('avatar'))).toBeNull();
    expect(toSqlParam(null, column('flags'))).toBeNull();
  });

  it('decodes base64 strings into Buffers', () => {
    expect(toSqlParam('AP/+', column('avatar'))).toEqual(Buffer.from('AP/+', 'base64'));
  });

  it('converts BIN() strings into big-endian Buffers sized to bit(N)', () => {
    expect(toSqlParam('10101010', column('flags'))).toEqual(Buffer.from([0xaa]));
    expect(toSqlParam('101', column('flags'))).toEqual(Buffer.from([0x05]));
  });

  it('pads BIT values to the declared width', () => {
    const wide = { ...column('flags'), columnType: 'bit(16)' };
    expect(toSqlParam('101', wide)).toEqual(Buffer.from([0x00, 0x05]));
  });

  it('stringifies JSON columns', () => {
    expect(toSqlParam({ theme: 'dark' }, column('prefs'))).toBe('{"theme":"dark"}');
  });

  it('formats Date values as DATETIME(6) literals', () => {
    const date = new Date(Date.UTC(2026, 0, 2, 3, 4, 5, 678));
    expect(toSqlParam(date, column('name'))).toBe('2026-01-02 03:04:05.678000');
  });

  it('passes primitives through unchanged', () => {
    expect(toSqlParam(42, column('id'))).toBe(42);
    expect(toSqlParam('Ana', column('name'))).toBe('Ana');
    expect(toSqlParam('1234.56', column('balance'))).toBe('1234.56');
  });
});

describe('primaryKeyParams', () => {
  it('wraps primitive ids for a single-column key', () => {
    expect(primaryKeyParams(1, meta)).toEqual([1]);
    expect(primaryKeyParams('abc', meta)).toEqual(['abc']);
  });

  it('orders composite keys by metadata order', () => {
    const composite: TableMetadata = {
      ...meta,
      primaryKey: ['tenant', 'id'],
      columns: [
        ...meta.columns,
        {
          name: 'tenant',
          dataType: 'varchar',
          columnType: 'varchar(36)',
          isNullable: false,
          isGenerated: false,
          isAutoIncrement: false,
        },
      ],
    };
    expect(primaryKeyParams({ id: 7, tenant: 'acme' }, composite)).toEqual(['acme', 7]);
  });

  it('rejects composite ids with a missing key column', () => {
    const composite: TableMetadata = { ...meta, primaryKey: ['tenant', 'id'] };
    expect(() => primaryKeyParams({ id: 7 }, composite)).toThrow(ValidationError);
  });
});

describe('buildStateReadSql', () => {
  it('serializes every column with the capture-time expressions', () => {
    const sql = buildStateReadSql(meta, false);
    expect(sql).toContain("JSON_OBJECT('id', `id`, 'name', `name`");
    expect(sql).toContain('TO_BASE64(`avatar`)');
    expect(sql).toContain('BIN(`flags`)');
    expect(sql).toContain('CAST(`balance` AS CHAR)');
    expect(sql).toContain('FROM `app`.`users` WHERE `id` = ?');
    expect(sql).not.toContain('FOR UPDATE');
  });

  it('locks the row when requested', () => {
    expect(buildStateReadSql(meta, true)).toContain(' FOR UPDATE');
  });
});

describe('buildCompensation', () => {
  it('compensates an INSERT with a DELETE of the current row', () => {
    const statement = buildCompensation(
      change({ operation: 'INSERT', previousState: null, newState: oldRow }),
      meta,
      oldRow,
      false,
    );
    expect(statement).toEqual({
      sql: 'DELETE FROM `app`.`users` WHERE `id` = ?',
      params: [1],
    });
  });

  it('returns null when a forced INSERT undo finds no row', () => {
    expect(
      buildCompensation(
        change({ operation: 'INSERT', previousState: null, newState: oldRow }),
        meta,
        null,
        true,
      ),
    ).toBeNull();
  });

  it('compensates an UPDATE with the previous state, skipping generated columns', () => {
    const statement = buildCompensation(change(), meta, { ...oldRow, name: 'Beatriz' }, false);
    expect(statement).not.toBeNull();
    expect(statement!.sql).toBe(
      'UPDATE `app`.`users` SET `id` = ?, `name` = ?, `flags` = ?, `avatar` = ?, ' +
        '`balance` = ?, `prefs` = ? WHERE `id` = ?',
    );
    expect(statement!.params).toEqual([
      1,
      'Ana',
      Buffer.from([0xaa]),
      Buffer.from('AP/+', 'base64'),
      '1234.56',
      '{"theme":"dark"}',
      1,
    ]);
    expect(statement!.sql).not.toContain('full_name');
  });

  it('restores the old primary key on a PK-changing UPDATE', () => {
    const pkChange = change({
      operation: 'UPDATE',
      primaryKey: 2,
      previousState: { ...oldRow, id: 1 },
      newState: { ...oldRow, id: 2, name: 'Beatriz' },
    });
    const statement = buildCompensation(pkChange, meta, { ...oldRow, id: 2 }, false);
    // SET includes the old id, WHERE targets the current (new) id.
    expect(statement!.sql).toContain('SET `id` = ?');
    expect(statement!.params).toEqual([
      1,
      'Ana',
      Buffer.from([0xaa]),
      Buffer.from('AP/+', 'base64'),
      '1234.56',
      '{"theme":"dark"}',
      2,
    ]);
  });

  it('compensates a DELETE with an INSERT of the previous state', () => {
    const statement = buildCompensation(
      change({ operation: 'DELETE', newState: null }),
      meta,
      null,
      false,
    );
    expect(statement).not.toBeNull();
    expect(statement!.sql).toBe(
      'INSERT INTO `app`.`users` (`id`, `name`, `flags`, `avatar`, `balance`, `prefs`) ' +
        'VALUES (?, ?, ?, ?, ?, ?)',
    );
    expect(statement!.params).toEqual([
      1,
      'Ana',
      Buffer.from([0xaa]),
      Buffer.from('AP/+', 'base64'),
      '1234.56',
      '{"theme":"dark"}',
    ]);
    expect(statement!.sql).not.toContain('full_name');
  });

  it('force-converges a resurrected row with an UPDATE instead of INSERT', () => {
    const statement = buildCompensation(
      change({ operation: 'DELETE', newState: null }),
      meta,
      { ...oldRow, name: 'Intruder' },
      true,
    );
    expect(statement!.sql).toContain('UPDATE `app`.`users` SET');
    expect(statement!.params.at(-1)).toBe(1);
  });

  it('re-INSERTs the previous state when the row is gone, with or without force', () => {
    expect(
      buildCompensation(change({ operation: 'DELETE', newState: null }), meta, null, false),
    ).not.toBeNull();
    expect(
      buildCompensation(change({ operation: 'DELETE', newState: null }), meta, null, true),
    ).not.toBeNull();
  });
});
