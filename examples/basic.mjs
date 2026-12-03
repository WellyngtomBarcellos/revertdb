/**
 * RevertDB — end-to-end walkthrough: track → history → preview → undo →
 * change sets → grouped undo.
 *
 * Requires the test database:  npm run test:db:up
 * Run with:                    npm run example:basic
 *
 * Connection settings come from `.env` (see `.env.example`) and fall back
 * to the docker-compose test database defaults.
 */
import 'dotenv/config';
import { RevertDB } from '../dist/index.js';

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

  step('Setup: demo tables (idempotent)');
  await driver.query('DROP TABLE IF EXISTS example_orders');
  await driver.query('DROP TABLE IF EXISTS example_users');
  await driver.query(`
    CREATE TABLE example_users (
      id INT PRIMARY KEY,
      name VARCHAR(50) NOT NULL,
      balance DECIMAL(10, 2) NOT NULL
    )
  `);
  await driver.query(`
    CREATE TABLE example_orders (
      id INT PRIMARY KEY,
      user_id INT NOT NULL,
      amount DECIMAL(10, 2) NOT NULL,
      CONSTRAINT fk_example_orders_user FOREIGN KEY (user_id) REFERENCES example_users (id)
    )
  `);

  step('track(): install capture triggers');
  await revert.track({ tables: ['example_users', 'example_orders'] });
  console.log(
    'tracked:',
    (await revert.listTracked()).map((t) => `${t.schema}.${t.table}`),
  );

  // Clear history left over from a previous run (the revertdb schema now exists).
  await driver.execute('DELETE FROM revertdb.changes WHERE table_name IN (?, ?)', [
    'example_users',
    'example_orders',
  ]);

  step('Application writes — captured automatically');
  await driver.execute('INSERT INTO example_users (id, name, balance) VALUES (?, ?, ?)', [
    10,
    'Alice',
    500,
  ]);
  await driver.execute('INSERT INTO example_users (id, name, balance) VALUES (?, ?, ?)', [
    11,
    'Bob',
    100,
  ]);
  console.log(
    'balances:',
    (await driver.execute('SELECT id, name, balance FROM example_users ORDER BY id')).rows,
  );

  step('history(): what happened to Alice?');
  const aliceHistory = await revert.history({ table: 'example_users', recordId: 10 });
  for (const change of aliceHistory) {
    console.log(
      `  ${change.operation} @ ${change.timestamp.toISOString()} by ${change.userId ?? '?'} — reverted: ${
        change.revertedAt ? 'yes' : 'no'
      }`,
    );
  }

  step('update + preview() — analyze without touching anything');
  await driver.execute('UPDATE example_users SET balance = ? WHERE id = ?', [450, 10]);
  const [aliceUpdate] = await revert.history({
    table: 'example_users',
    recordId: 10,
    activeOnly: true,
    limit: 1,
  });
  const preview = await revert.preview(aliceUpdate.id);
  console.log('compensating action:', preview.compensatingAction);
  console.log('canUndo:', preview.canUndo);
  console.log('current  balance:', preview.currentState.balance);
  console.log('after undo balance:', preview.stateAfterUndo.balance);

  step('undo() — revert the update atomically');
  await revert.undo(aliceUpdate.id);
  const afterUndo = await driver.execute('SELECT balance FROM example_users WHERE id = ?', [10]);
  console.log('Alice balance restored to:', afterUndo.rows[0].balance);

  step('runChangeSet(): transfer + order as one unit');
  const changeSet = await revert.runChangeSet('alice-to-bob-transfer', async (tx) => {
    await tx.execute('UPDATE example_users SET balance = balance - ? WHERE id = ?', [50, 10]);
    await tx.execute('UPDATE example_users SET balance = balance + ? WHERE id = ?', [50, 11]);
    await tx.execute(
      'INSERT INTO example_orders (id, user_id, amount) VALUES (?, ?, ?)',
      [1000, 10, 50],
    );
  });
  console.log('change set:', changeSet.id, '—', changeSet.label);
  console.log('captured changes:', changeSet.changeIds.length);
  console.log(
    'balances:',
    (await driver.execute('SELECT id, balance FROM example_users ORDER BY id')).rows,
  );
  console.log(
    'orders:',
    (await driver.execute('SELECT id, user_id, amount FROM example_orders')).rows,
  );

  step('undoChangeSet(): revert everything in one transaction (FK-ordered)');
  const previews = await revert.undoChangeSet(changeSet.id);
  for (const p of previews) {
    const note = p.conflict ? p.conflict.reason : p.canUndo ? 'can undo' : 'just reverted';
    console.log(`  ${p.change.operation} → ${p.compensatingAction} (${p.change.table}) — ${note}`);
  }
  console.log(
    'balances:',
    (await driver.execute('SELECT id, balance FROM example_users ORDER BY id')).rows,
  );
  console.log('orders:', (await driver.execute('SELECT id FROM example_orders')).rows);

  step('untrack(): stop capturing (history is preserved)');
  await revert.untrack(['example_users', 'example_orders']);
  console.log('tracked now:', await revert.listTracked());

  await driver.query('DROP TABLE IF EXISTS example_orders');
  await driver.query('DROP TABLE IF EXISTS example_users');
  console.log('\nDone — demo tables cleaned up.');
} finally {
  await revert.disconnect();
}
