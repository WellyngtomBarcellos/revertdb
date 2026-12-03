/**
 * RevertDB — capture setup CLI for your application database.
 *
 * Reads DB_* from `.env` (see `.env.example`).
 *
 * Usage:
 *   npm run track                     # inventory: tables, PKs, tracked status
 *   npm run track -- users posts      # enable capture (install triggers)
 *   npm run track -- --untrack users  # remove capture (history is preserved)
 *   npm run track -- --help
 */
import 'dotenv/config';
import {
  RevertDB,
  ConnectionError,
  QueryError,
  TableNotFoundError,
  TrackingError,
  ValidationError,
} from '../dist/index.js';

const connection = {
  host: process.env.DB_HOST ?? 'localhost',
  port: Number(process.env.DB_PORT ?? 3306),
  user: process.env.DB_USER ?? 'root',
  password: process.env.DB_PASSWORD ?? '',
  database: process.env.DB_NAME ?? 'application',
};

const USAGE = `Usage:
  npm run track                     inventory: tables, PKs, tracked status
  npm run track -- <table> [...]    enable capture on the given tables
  npm run track -- --untrack <table> [...]   remove capture (history kept)
Connection settings come from DB_* in .env (see .env.example).`;

const HIGH_VOLUME_ROWS = 100_000;

const args = process.argv.slice(2);
if (args.includes('--help') || args.includes('-h')) {
  console.log(USAGE);
  process.exit(0);
}
const untrack = args.includes('--untrack');
const tables = args.filter((arg) => arg !== '--untrack');

const revert = new RevertDB({ driver: 'mysql', connection });

function fail(error) {
  const hint = (text) => console.error(`  hint: ${text}`);
  console.error(`Error: ${error.message}`);
  if (error instanceof ConnectionError) {
    hint(
      `check DB_HOST/DB_PORT/DB_USER/DB_PASSWORD/DB_NAME in .env (target: ${connection.host}:${connection.port}/${connection.database})`,
    );
  } else if (error instanceof TableNotFoundError) {
    hint('run "npm run track" to list the available tables');
  } else if (error instanceof TrackingError) {
    hint('tables need a PRIMARY KEY to be trackable (undo relies on it)');
  } else if (error instanceof QueryError && error.errno === 1044) {
    hint('missing privileges — see "Required MySQL privileges" in the README');
  } else if (error instanceof QueryError && error.errno === 1419) {
    hint(
      'binlog is on: an admin must run SET PERSIST log_bin_trust_function_creators = 1 (README)',
    );
  } else if (error instanceof ValidationError) {
    hint(USAGE.replace(/\n/g, ' '));
  }
  process.exitCode = 1;
}

async function inventory() {
  const schema = connection.database;
  const driver = revert.getDriver();
  const { rows } = await driver.execute(
    'SELECT TABLE_NAME AS name, TABLE_ROWS AS approx_rows FROM information_schema.TABLES WHERE TABLE_SCHEMA = ? ORDER BY TABLE_NAME',
    [schema],
  );
  const { rows: pkRows } = await driver.execute(
    'SELECT TABLE_NAME AS tbl, COLUMN_NAME AS col FROM information_schema.KEY_COLUMN_USAGE WHERE TABLE_SCHEMA = ? AND CONSTRAINT_NAME = ? ORDER BY TABLE_NAME, ORDINAL_POSITION',
    [schema, 'PRIMARY'],
  );
  const pkByTable = new Map();
  for (const row of pkRows) {
    if (!pkByTable.has(row.tbl)) pkByTable.set(row.tbl, []);
    pkByTable.get(row.tbl).push(row.col);
  }
  const tracked = new Set(
    (await revert.listTracked()).filter((ref) => ref.schema === schema).map((ref) => ref.table),
  );

  console.log(`Tables in "${schema}" (${rows.length}):`);
  for (const row of rows) {
    const pk = pkByTable.get(row.name);
    const pkLabel = pk ? pk.join(', ') : 'NO PRIMARY KEY';
    const flags = [
      tracked.has(row.name) ? 'TRACKED' : '',
      row.approx_rows >= HIGH_VOLUME_ROWS ? 'high write volume' : '',
      pk ? '' : 'not trackable',
    ].filter(Boolean);
    console.log(
      `  ${row.name}  (~${row.approx_rows} rows)  PK: ${pkLabel}${
        flags.length ? `  [${flags.join(', ')}]` : ''
      }`,
    );
  }
  console.log(`\nTracked now: ${tracked.size > 0 ? [...tracked].join(', ') : '(none)'}`);
  console.log(`\n${USAGE}`);
}

async function main() {
  await revert.connect();
  if (tables.length === 0) {
    if (untrack) {
      throw new ValidationError('--untrack requires at least one table name');
    }
    await inventory();
    return;
  }

  if (untrack) {
    await revert.untrack(tables);
    console.log(`Capture removed from: ${tables.join(', ')} (history preserved)`);
  } else {
    await revert.track({ tables });
    console.log(`Capture enabled on: ${tables.join(', ')}`);
  }
  const tracked = (await revert.listTracked())
    .filter((ref) => ref.schema === connection.database)
    .map((ref) => ref.table);
  console.log(`Tracked now: ${tracked.length > 0 ? tracked.join(', ') : '(none)'}`);
  if (!untrack) {
    console.log('New INSERT/UPDATE/DELETE on these tables are captured from now on.');
    console.log('See docs/api.md for history()/preview()/undo().');
  }
}

try {
  await main();
} catch (error) {
  fail(error);
} finally {
  await revert.disconnect().catch(() => undefined);
}
