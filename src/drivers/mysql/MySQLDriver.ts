import { createPool, type Pool, type PoolConnection, type ResultSetHeader } from 'mysql2/promise';

import type {
  DatabaseDriver,
  QueryResult,
  TransactionContext,
} from '../../contracts/DatabaseDriver';
import { ConnectionError } from '../../exceptions/ConnectionError';
import { QueryError } from '../../exceptions/QueryError';
import { normalizeConnectionOptions, type MySQLConnectionOptions } from './connectionOptions';

type SqlMethod = 'query' | 'execute';

/** Structural view of the mysql2 surfaces used by this driver. */
interface QueryCapable {
  query(sql: string, values?: unknown[]): Promise<[unknown, unknown]>;
  execute(sql: string, values?: unknown[]): Promise<[unknown, unknown]>;
}

function toQueryError(error: unknown): QueryError {
  if (error instanceof QueryError) return error;
  const cause = error as { message?: string; errno?: number } | undefined;
  return new QueryError(cause?.message ?? 'MySQL query failed', {
    cause: error,
    errno: typeof cause?.errno === 'number' ? cause.errno : undefined,
  });
}

async function runQuery<T>(
  executor: Pool | PoolConnection,
  method: SqlMethod,
  sql: string,
  params: readonly unknown[],
): Promise<QueryResult<T>> {
  const target = executor as unknown as QueryCapable;
  try {
    const [result] =
      method === 'query'
        ? await target.query(sql, [...params])
        : await target.execute(sql, [...params]);
    if (Array.isArray(result)) {
      return { rows: result as T[], affectedRows: 0, insertId: 0 };
    }
    const header = result as ResultSetHeader;
    return {
      rows: [],
      affectedRows: header?.affectedRows ?? 0,
      insertId: Number(header?.insertId ?? 0),
    };
  } catch (error) {
    throw toQueryError(error);
  }
}

/**
 * MySQL driver built on a mysql2 connection pool.
 *
 * - `query()` uses the text protocol (DDL such as CREATE TRIGGER).
 * - `execute()` uses server-side prepared statements for all parameterized
 *   DML/DQL (SQL injection defense per ADR-003).
 * - `transaction()` borrows a dedicated connection for the whole callback,
 *   so BEGIN/COMMIT/ROLLBACK and all statements share one session —
 *   required for trigger-captured history to roll back with the DML.
 */
export class MySQLDriver implements DatabaseDriver {
  private readonly options: ReturnType<typeof normalizeConnectionOptions>;
  private pool: Pool | null = null;

  constructor(options: MySQLConnectionOptions) {
    this.options = normalizeConnectionOptions(options);
  }

  async connect(): Promise<void> {
    if (this.pool) return;
    const pool = createPool({
      host: this.options.host,
      port: this.options.port,
      user: this.options.user,
      password: this.options.password,
      database: this.options.database,
      connectionLimit: this.options.connectionLimit,
      connectTimeout: this.options.connectTimeoutMs,
      allowPublicKeyRetrieval: this.options.allowPublicKeyRetrieval,
      // supportBigNumbers keeps unsafe BIGINT/DECIMAL exact (as strings) while
      // regular integers stay numbers; bigNumberStrings must stay false because
      // it would stringify every integer column.
      dateStrings: false,
      supportBigNumbers: true,
      bigNumberStrings: false,
      multipleStatements: false,
    });
    try {
      await pool.query('SELECT 1');
    } catch (error) {
      await pool.end().catch(() => undefined);
      throw new ConnectionError(
        `Failed to connect to MySQL at ${this.options.host}:${this.options.port}: ${
          (error as Error).message
        }`,
        { cause: error },
      );
    }
    this.pool = pool;
  }

  async disconnect(): Promise<void> {
    const pool = this.pool;
    this.pool = null;
    if (!pool) return;
    try {
      await pool.end();
    } catch (error) {
      throw new ConnectionError('Failed to close MySQL connection pool', { cause: error });
    }
  }

  isConnected(): boolean {
    return this.pool !== null;
  }

  async query<T = Record<string, unknown>>(
    sql: string,
    params: readonly unknown[] = [],
  ): Promise<QueryResult<T>> {
    return runQuery<T>(this.requirePool(), 'query', sql, params);
  }

  async execute<T = Record<string, unknown>>(
    sql: string,
    params: readonly unknown[] = [],
  ): Promise<QueryResult<T>> {
    return runQuery<T>(this.requirePool(), 'execute', sql, params);
  }

  async transaction<T>(fn: (tx: TransactionContext) => Promise<T>): Promise<T> {
    const pool = this.requirePool();
    let connection: PoolConnection;
    try {
      connection = await pool.getConnection();
    } catch (error) {
      throw new ConnectionError('Failed to acquire MySQL connection', { cause: error });
    }
    try {
      await connection.beginTransaction();
      const tx: TransactionContext = {
        query: <R = Record<string, unknown>>(sql: string, params: readonly unknown[] = []) =>
          runQuery<R>(connection, 'query', sql, params),
        execute: <R = Record<string, unknown>>(sql: string, params: readonly unknown[] = []) =>
          runQuery<R>(connection, 'execute', sql, params),
      };
      const result = await fn(tx);
      await connection.commit();
      return result;
    } catch (error) {
      await connection.rollback().catch(() => undefined);
      throw error;
    } finally {
      connection.release();
    }
  }

  private requirePool(): Pool {
    if (!this.pool) {
      throw new ConnectionError('MySQL driver is not connected. Call connect() first.');
    }
    return this.pool;
  }
}
