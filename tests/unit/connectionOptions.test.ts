import { describe, expect, it } from 'vitest';

import { ConfigurationError } from '../../src/exceptions/ConfigurationError';
import { normalizeConnectionOptions } from '../../src/drivers/mysql/connectionOptions';

const valid = { host: 'localhost', user: 'root', password: 'secret', database: 'app' };

describe('normalizeConnectionOptions', () => {
  it('applies defaults', () => {
    expect(normalizeConnectionOptions(valid)).toEqual({
      host: 'localhost',
      port: 3306,
      user: 'root',
      password: 'secret',
      database: 'app',
      connectionLimit: 10,
      connectTimeoutMs: 10_000,
      allowPublicKeyRetrieval: true,
    });
  });

  it('keeps explicit values', () => {
    const result = normalizeConnectionOptions({
      ...valid,
      port: 33061,
      connectionLimit: 5,
      connectTimeoutMs: 2000,
      allowPublicKeyRetrieval: false,
    });
    expect(result.port).toBe(33061);
    expect(result.connectionLimit).toBe(5);
    expect(result.connectTimeoutMs).toBe(2000);
    expect(result.allowPublicKeyRetrieval).toBe(false);
  });

  it('defaults missing password to empty string', () => {
    const { password: _password, ...noPassword } = valid;
    expect(normalizeConnectionOptions(noPassword).password).toBe('');
  });

  it.each([
    [{ ...valid, host: '' }, 'host'],
    [{ ...valid, user: '' }, 'user'],
    [{ ...valid, database: '' }, 'database'],
    [{ ...valid, port: 0 }, 'port'],
    [{ ...valid, port: 70000 }, 'port'],
    [{ ...valid, port: 1.5 }, 'port'],
    [{ ...valid, connectionLimit: 0 }, 'connectionLimit'],
    [{ ...valid, connectTimeoutMs: -1 }, 'connectTimeoutMs'],
    [{ ...valid, allowPublicKeyRetrieval: 'yes' as unknown as boolean }, 'allowPublicKeyRetrieval'],
  ])('rejects invalid options (%#)', (options, expectedInMessage) => {
    expect(() => normalizeConnectionOptions(options)).toThrow(ConfigurationError);
    expect(() => normalizeConnectionOptions(options)).toThrow(expectedInMessage);
  });

  it('rejects non-object input', () => {
    expect(() => normalizeConnectionOptions(undefined as never)).toThrow(ConfigurationError);
  });
});
