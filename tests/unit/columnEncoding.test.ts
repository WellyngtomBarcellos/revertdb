import { describe, expect, it } from 'vitest';

import { deriveEncoding, stateExpression } from '../../src/tracking/columnEncoding';
import type { ColumnMetadata } from '../../src/models/TableMetadata';

function column(name: string, dataType: string): ColumnMetadata {
  return {
    name,
    dataType,
    columnType: dataType,
    isNullable: true,
    isGenerated: false,
    isAutoIncrement: false,
  };
}

describe('deriveEncoding', () => {
  it.each(['blob', 'tinyblob', 'mediumblob', 'longblob', 'binary', 'varbinary'])(
    'maps binary type %s to base64',
    (type) => {
      expect(deriveEncoding(type)).toBe('base64');
    },
  );

  it.each(['geometry', 'point', 'multipolygon', 'geometrycollection'])(
    'maps spatial type %s to base64',
    (type) => {
      expect(deriveEncoding(type)).toBe('base64');
    },
  );

  it('maps bit to bit', () => {
    expect(deriveEncoding('bit')).toBe('bit');
  });

  it.each(['decimal', 'numeric', 'DECIMAL'])('maps %s to decimal-string', (type) => {
    expect(deriveEncoding(type)).toBe('decimal-string');
  });

  it.each([
    'int',
    'varchar',
    'text',
    'char',
    'json',
    'datetime',
    'timestamp',
    'date',
    'time',
    'year',
    'float',
    'double',
    'enum',
    'set',
    'bigint',
    'tinyint',
  ])('maps %s to raw', (type) => {
    expect(deriveEncoding(type)).toBe('raw');
  });
});

describe('stateExpression', () => {
  it('uses the raw reference for plain columns', () => {
    expect(stateExpression(column('name', 'varchar'), 'NEW')).toBe('NEW.`name`');
    expect(stateExpression(column('id', 'int'), 'OLD')).toBe('OLD.`id`');
  });

  it('wraps binary columns in TO_BASE64', () => {
    expect(stateExpression(column('avatar', 'longblob'), 'NEW')).toBe('TO_BASE64(NEW.`avatar`)');
  });

  it('wraps bit columns in BIN', () => {
    expect(stateExpression(column('flags', 'bit'), 'NEW')).toBe('BIN(NEW.`flags`)');
  });

  it('casts decimals to CHAR', () => {
    expect(stateExpression(column('balance', 'decimal'), 'OLD')).toBe(
      'CAST(OLD.`balance` AS CHAR)',
    );
  });

  it('embeds JSON columns directly', () => {
    expect(stateExpression(column('prefs', 'json'), 'NEW')).toBe('NEW.`prefs`');
  });
});
