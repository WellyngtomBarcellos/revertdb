import { describe, expect, it } from 'vitest';

import { RevertDB } from '../../src/core/RevertDB';
import { ConfigurationError } from '../../src/exceptions/ConfigurationError';
import { ConnectionError } from '../../src/exceptions/ConnectionError';

const validConfig = {
  driver: 'mysql' as const,
  connection: { host: 'localhost', user: 'root', password: 'secret', database: 'app' },
};

describe('RevertDB configuration', () => {
  it('accepts a valid config', () => {
    const revert = new RevertDB(validConfig);
    expect(revert.isConnected()).toBe(false);
  });

  it('rejects an unsupported driver', () => {
    expect(() => new RevertDB({ ...validConfig, driver: 'postgres' as never })).toThrow(
      ConfigurationError,
    );
  });

  it('rejects a missing connection object', () => {
    expect(() => new RevertDB({ driver: 'mysql', connection: undefined as never })).toThrow(
      ConfigurationError,
    );
  });

  it('rejects invalid connection details eagerly', () => {
    expect(
      () =>
        new RevertDB({
          driver: 'mysql',
          connection: { host: '', user: 'root', database: 'app' },
        }),
    ).toThrow(ConfigurationError);
  });

  it('rejects a null config', () => {
    expect(() => new RevertDB(null as never)).toThrow(ConfigurationError);
  });
});

describe('RevertDB connection lifecycle', () => {
  it('throws a ConnectionError when querying while disconnected', async () => {
    const revert = new RevertDB(validConfig);
    await expect(revert.getDriver().query('SELECT 1')).rejects.toThrow(ConnectionError);
  });

  it('connect() and disconnect() are idempotent', async () => {
    const revert = new RevertDB({
      driver: 'mysql',
      connection: { host: '127.0.0.1', user: 'nobody', database: 'nope', connectTimeoutMs: 500 },
    });
    // Disconnect before ever connecting: no-op.
    await expect(revert.disconnect()).resolves.toBeUndefined();
    expect(revert.isConnected()).toBe(false);
    // Connect to an unreachable server must fail with ConnectionError.
    await expect(revert.connect()).rejects.toThrow(ConnectionError);
    expect(revert.isConnected()).toBe(false);
  });
});
