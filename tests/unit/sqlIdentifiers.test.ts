import { describe, expect, it } from 'vitest';

import { ValidationError } from '../../src/exceptions/ValidationError';
import {
  assertIdentifier,
  isValidIdentifier,
  quoteIdentifier,
  quoteQualifiedName,
  splitQualifiedName,
} from '../../src/utils/sqlIdentifiers';

describe('isValidIdentifier', () => {
  it.each(['users', 'user_posts', '_internal', '$cached', 'a1', 'A'])(
    'accepts valid identifier %s',
    (name) => {
      expect(isValidIdentifier(name)).toBe(true);
    },
  );

  it.each([
    '',
    '1table',
    'user posts',
    'users; DROP TABLE users',
    'users`',
    'users--',
    'user.name.part',
    'a'.repeat(65),
    null,
    undefined,
    42,
    {},
  ])('rejects invalid identifier %s', (name) => {
    expect(isValidIdentifier(name)).toBe(false);
  });
});

describe('assertIdentifier', () => {
  it('returns the identifier when valid', () => {
    expect(assertIdentifier('users', 'table')).toBe('users');
  });

  it('throws ValidationError with value for invalid names', () => {
    expect(() => assertIdentifier('bad name', 'table')).toThrow(ValidationError);
    try {
      assertIdentifier('bad name', 'table');
    } catch (error) {
      expect(error).toBeInstanceOf(ValidationError);
      expect((error as ValidationError).code).toBe('E_VALIDATION');
      expect((error as ValidationError).value).toBe('bad name');
      expect((error as ValidationError).message).toContain('table');
    }
  });

  it('accepts identifiers that merely start with revertdb_ (schema-level protection lives in ChangeManager)', () => {
    expect(() => assertIdentifier('revertdb_test', 'schema name')).not.toThrow();
    expect(() => assertIdentifier('revertdb_meta', 'table name')).not.toThrow();
  });
});

describe('quoteIdentifier', () => {
  it('wraps valid identifiers in backticks', () => {
    expect(quoteIdentifier('users')).toBe('`users`');
  });

  it('never quotes unvalidated input', () => {
    expect(() => quoteIdentifier('users; DROP TABLE x')).toThrow(ValidationError);
  });
});

describe('splitQualifiedName / quoteQualifiedName', () => {
  it('splits schema.table', () => {
    expect(splitQualifiedName('app.users')).toEqual(['app', 'users']);
    expect(quoteQualifiedName('app.users')).toBe('`app`.`users`');
  });

  it('accepts a bare table name', () => {
    expect(splitQualifiedName('users')).toEqual(['users']);
  });

  it('rejects more than two parts', () => {
    expect(() => splitQualifiedName('a.b.c')).toThrow(ValidationError);
  });

  it('rejects invalid parts', () => {
    expect(() => quoteQualifiedName('app.user s')).toThrow(ValidationError);
    expect(() => quoteQualifiedName('app.users;--')).toThrow(ValidationError);
  });
});
