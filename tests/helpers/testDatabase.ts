import { MySQLDriver } from '../../src/drivers/mysql/MySQLDriver';
import type { MySQLConnectionOptions } from '../../src/drivers/mysql/connectionOptions';

/**
 * Connection settings for the test database started by
 * `npm run test:db:up` (scripts/docker-compose.test.yml).
 */
export const testConnection: MySQLConnectionOptions = {
  host: process.env['REVERTDB_TEST_HOST'] ?? '127.0.0.1',
  port: Number(process.env['REVERTDB_TEST_PORT'] ?? 33061),
  user: process.env['REVERTDB_TEST_USER'] ?? 'root',
  password: process.env['REVERTDB_TEST_PASSWORD'] ?? 'root',
  database: process.env['REVERTDB_TEST_DATABASE'] ?? 'revertdb_test',
};

/**
 * Probe the test database once; integration suites are skipped when it
 * is unreachable so `npm test` stays green without Docker.
 */
export async function isMySQLAvailable(): Promise<boolean> {
  const driver = new MySQLDriver(testConnection);
  try {
    await driver.connect();
    return true;
  } catch {
    return false;
  } finally {
    await driver.disconnect().catch(() => undefined);
  }
}
