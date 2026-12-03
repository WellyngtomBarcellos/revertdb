/**
 * RevertDB — conflict detection demo: a row changed after the captured
 * operation blocks the undo with STATE_DIVERGED; `strategy: 'force'` is
 * the explicit opt-in override.
 *
 * Requires the test database:  npm run test:db:up
 * Run with:                    npm run example:conflict
 *
 * Connection settings come from `.env` (see `.env.example`) and fall back
 * to the docker-compose test database defaults.
 */
import 'dotenv/config';
import { RevertDB, ConflictError } from '../dist/index.js';

const connection = {
  host: process.env.REVERTDB_TEST_HOST ?? '127.0.0.1',
  port: Number(process.env.REVERTDB_TEST_PORT ?? 33061),
  user: process.env.REVERTDB_TEST_USER ?? 'root',
  password: process.env.REVERTDB_TEST_PASSWORD ?? 'root',
  database: process.env.REVERTDB_TEST_DATABASE ?? 'revertdb_test',
};

const step = (title) => console.log(`\n=== ${title} ===`);

const revert = new RevertDB({ driver: 'mysql', connection });

try {
  await revert.connect();
  const driver = revert.getDriver();

  step('Setup: demo table (idempotent)');
  await driver.query('DROP TABLE IF EXISTS example_conflict');
  await driver.query(`
    CREATE TABLE example_conflict (
      id INT PRIMARY KEY,
      status VARCHAR(50) NOT NULL
    )
  `);

  await revert.track({ tables: ['example_conflict'] });
  await driver.execute('DELETE FROM revertdb.changes WHERE table_name = ?', ['example_conflict']);

  step('Capture an UPDATE');
  await driver.execute('INSERT INTO example_conflict (id, status) VALUES (?, ?)', [1, 'new']);
  await driver.execute('UPDATE example_conflict SET status = ? WHERE id = ?', ['approved', 1]);
  const [captured] = await revert.history({
    table: 'example_conflict',
    activeOnly: true,
    limit: 1,
  });
  console.log(
    `captured: ${captured.operation} ${captured.previousState.status} → ${captured.newState.status}`,
  );

  step('Another writer changes the row afterwards');
  await driver.execute('UPDATE example_conflict SET status = ? WHERE id = ?', ['archived', 1]);
  console.log('current status: archived (diverged from the captured "approved")');

  step('preview() reports the conflict without mutating');
  const preview = await revert.preview(captured.id);
  console.log('canUndo:', preview.canUndo);
  console.log('conflict:', preview.conflict?.reason, '—', preview.conflict?.message);
  console.log('changed columns:', preview.conflict?.changedColumns);

  step('undo() aborts by default — nothing is touched');
  try {
    await revert.undo(captured.id);
    console.log('unexpected: undo succeeded');
  } catch (error) {
    if (error instanceof ConflictError) {
      console.log(`ConflictError (${error.code}): ${error.conflict.reason}`);
    } else {
      throw error;
    }
  }
  const statusAfterAbort = await driver.execute(
    'SELECT status FROM example_conflict WHERE id = ?',
    [1],
  );
  console.log('status after aborted undo:', statusAfterAbort.rows[0].status, '(unchanged)');

  step('strategy: force — explicit opt-in applies the compensation anyway');
  const forced = await revert.undo(captured.id, { strategy: 'force' });
  console.log('forced undo, compensating action:', forced.compensatingAction);
  const row = await driver.execute('SELECT status FROM example_conflict WHERE id = ?', [1]);
  console.log('status after force undo:', row.rows[0].status, '(restored to "new")');

  await revert.untrack(['example_conflict']);
  await driver.query('DROP TABLE IF EXISTS example_conflict');
  console.log('\nDone — demo table cleaned up.');
} finally {
  await revert.disconnect();
}
