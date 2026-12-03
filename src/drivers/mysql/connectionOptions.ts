import { ConfigurationError } from '../../exceptions/ConfigurationError';

/**
 * Connection options for the MySQL driver.
 */
export interface MySQLConnectionOptions {
  host: string;
  port?: number;
  user: string;
  password?: string;
  database: string;
  /** Maximum simultaneous connections in the pool. Default: 10. */
  connectionLimit?: number;
  /** Connection timeout in milliseconds. Default: 10_000. */
  connectTimeoutMs?: number;
  /**
   * Allow retrieving the server's RSA public key during
   * `caching_sha2_password` full authentication over plain TCP (MySQL 8
   * default auth plugin). Default: `true` so connections work out of the
   * box. Set `false` to require TLS (`ssl`) or a pinned `serverPublicKey`
   * instead — recommended on untrusted networks, where a MITM could
   * otherwise substitute the key and recover the password.
   */
  allowPublicKeyRetrieval?: boolean;
}

/** Options after validation and default resolution. */
export type NormalizedMySQLConnectionOptions = Required<
  Pick<
    MySQLConnectionOptions,
    | 'host'
    | 'port'
    | 'user'
    | 'database'
    | 'connectionLimit'
    | 'connectTimeoutMs'
    | 'allowPublicKeyRetrieval'
  >
> & { password: string };

/**
 * Parse and validate the user-supplied connection options, applying defaults.
 * @throws {ConfigurationError} when any option is invalid.
 */
export function normalizeConnectionOptions(
  options: MySQLConnectionOptions,
): NormalizedMySQLConnectionOptions {
  const failures: string[] = [];
  if (typeof options?.host !== 'string' || options.host.length === 0) {
    failures.push('"host" must be a non-empty string');
  }
  if (typeof options?.user !== 'string' || options.user.length === 0) {
    failures.push('"user" must be a non-empty string');
  }
  if (typeof options?.database !== 'string' || options.database.length === 0) {
    failures.push('"database" must be a non-empty string');
  }
  if (
    options?.port !== undefined &&
    (!Number.isInteger(options.port) || options.port < 1 || options.port > 65535)
  ) {
    failures.push('"port" must be an integer between 1 and 65535');
  }
  if (
    options?.connectionLimit !== undefined &&
    (!Number.isInteger(options.connectionLimit) || options.connectionLimit < 1)
  ) {
    failures.push('"connectionLimit" must be a positive integer');
  }
  if (
    options?.connectTimeoutMs !== undefined &&
    (!Number.isInteger(options.connectTimeoutMs) || options.connectTimeoutMs < 1)
  ) {
    failures.push('"connectTimeoutMs" must be a positive integer');
  }
  if (options?.password !== undefined && typeof options.password !== 'string') {
    failures.push('"password" must be a string');
  }
  if (
    options?.allowPublicKeyRetrieval !== undefined &&
    typeof options.allowPublicKeyRetrieval !== 'boolean'
  ) {
    failures.push('"allowPublicKeyRetrieval" must be a boolean');
  }
  if (failures.length > 0) {
    throw new ConfigurationError(`Invalid MySQL connection options: ${failures.join('; ')}`);
  }
  return {
    host: options.host,
    port: options.port ?? 3306,
    user: options.user,
    password: options.password ?? '',
    database: options.database,
    connectionLimit: options.connectionLimit ?? 10,
    connectTimeoutMs: options.connectTimeoutMs ?? 10_000,
    allowPublicKeyRetrieval: options.allowPublicKeyRetrieval ?? true,
  };
}
