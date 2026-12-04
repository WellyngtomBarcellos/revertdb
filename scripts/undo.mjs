#!/usr/bin/env node
/**
 * RevertDB — undo CLI for changes captured in `revertdb.changes`.
 *
 * Reads DB_* from `.env` (see `.env.example`).
 *
 * Usage:
 *   npm run undo -- <change-id>        preview + undo one change
 *   npm run undo -- --last             preview + undo the most recent active change
 *   npm run undo -- --dry-run <id>     preview only (no mutation)
 *   npm run undo -- --force <id>       bypass divergence checks (explicit opt-in)
 *   revert --last                     alias of "undo --last"
 *   revert --id <change-id>           alias of "undo <change-id>"
 *   revert --preview [<change-id>]   alias of "undo --dry-run [<change-id>]" (last if omitted)
 */
import 'dotenv/config';
import {
  RevertDB,
  ConnectionError,
  ConflictError,
  UndoNotFoundError,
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
  npm run undo -- <change-id>      preview + undo one change
  npm run undo -- --last           preview + undo the most recent active change
  npm run undo -- --dry-run <id>   preview only (no mutation)
  npm run undo -- --force <id>     bypass divergence checks (explicit opt-in)
  revert --last                    alias of "undo --last"
  revert --id <change-id>          alias of "undo <change-id>"
  revert --preview [<change-id>]  alias of "undo --dry-run [<change-id>]" (last if omitted)
Change ids come from revertdb.changes or revert.history().`;

const rawArgs = process.argv.slice(2).filter((arg) => arg !== '--');
if (rawArgs.includes('--help') || rawArgs.includes('-h')) {
  console.log(USAGE);
  process.exit(0);
}
let args = rawArgs;
if (args[0] === 'revert') {
  args = args.slice(1);
}

const flags = new Set();
const positional = [];
for (const arg of args) {
  if (arg === '--dry-run') {
    flags.add('dryRun');
  } else if (arg === '--force') {
    flags.add('force');
  } else if (arg === '--last') {
    flags.add('last');
  } else if (arg === '--preview') {
    flags.add('preview');
  } else if (arg === '--id') {
    flags.add('id');
  } else if (arg.startsWith('--')) {
    console.error(`Error: unknown flag "${arg}".`);
    console.error(USAGE);
    process.exit(1);
  } else {
    positional.push(arg);
  }
}

const dryRun = flags.has('dryRun');
const force = flags.has('force');
const wantLast = flags.has('last');
const wantPreview = flags.has('preview');
const wantId = flags.has('id');

if (positional.length > 1) {
  console.error(`Error: expected at most one change id, got: ${positional.join(', ')}.`);
  console.error(USAGE);
  process.exit(1);
}

let id = undefined;
if (wantId) {
  if (positional.length !== 1) {
    console.error('Error: --id requires a change id.');
    console.error(USAGE);
    process.exit(1);
  }
  id = positional[0];
} else if (positional.length === 1) {
  id = positional[0];
}

const willPreview = dryRun || wantPreview;
const useLastTarget = !id && (wantLast || willPreview);

if (wantLast && id) {
  console.error('Error: use either --last or a change id, not both.');
  console.error(USAGE);
  process.exit(1);
}

if (!id && !useLastTarget) {
  console.error('Error: missing change id.');
  console.error(USAGE);
  process.exit(1);
}

const revert = new RevertDB({ driver: 'mysql', connection });

function printPreview(preview) {
  const change = preview.change;
  console.log(`change:     ${change.id}`);
  console.log(
    `table:      ${change.schema}.${change.table}  (${change.operation}, pk ${JSON.stringify(change.primaryKey)})`,
  );
  console.log(`when:       ${change.timestamp.toISOString()}  by ${change.userId ?? 'unknown'}`);
  console.log(`would do:   ${preview.compensatingAction} (restore previous_state)`);
  if (preview.canUndo) {
    console.log('canUndo:   yes');
  } else {
    console.log(`canUndo:   NO — ${preview.conflict.reason}: ${preview.conflict.message}`);
    if (preview.conflict.changedColumns.length > 0) {
      console.log(`           changed columns: ${preview.conflict.changedColumns.join(', ')}`);
    }
  }
}

function fail(error) {
  const hint = (text) => console.error(`  hint: ${text}`);
  console.error(`Error: ${error.message}`);
  if (error instanceof ConnectionError) {
    hint(
      `check DB_HOST/DB_PORT/DB_USER/DB_PASSWORD/DB_NAME in .env (target: ${connection.host}:${connection.port}/${connection.database})`,
    );
  } else if (error instanceof UndoNotFoundError) {
    hint(
      'list candidates with: SELECT id, operation, table_name FROM revertdb.changes WHERE reverted_at_us IS NULL',
    );
  } else if (error instanceof ConflictError) {
    if (error.conflict.reason === 'ALREADY_REVERTED') {
      hint('nothing to do — this change is already reverted');
    } else {
      hint(
        'the row changed after capture — inspect with --dry-run, then fix the data or opt in with --force',
      );
    }
  } else if (error instanceof ValidationError) {
    hint(USAGE.replace(/\n/g, ' '));
  }
  process.exitCode = 1;
}

async function main() {
  await revert.connect();

  let targetId = id;
  if (!targetId) {
    const [last] = await revert.history({ activeOnly: true, limit: 1 });
    if (!last) {
      throw new UndoNotFoundError('there is no active change to undo');
    }
    targetId = last.id;
  }

  const preview = await revert.preview(targetId);
  printPreview(preview);

  if (willPreview) {
    console.log('\ndry run — nothing was changed.');
    return;
  }

  if (!preview.canUndo && !force) {
    throw new ConflictError(preview.conflict);
  }

  const result = await revert.undo(targetId, force ? { strategy: 'force' } : undefined);
  const after = await revert.getChange(targetId);
  const revertedAt = after.revertedAt ?? new Date();
  console.log(`\nreverted at ${revertedAt.toISOString()} via ${result.compensatingAction}.`);
}

try {
  await main();
} catch (error) {
  fail(error);
} finally {
  await revert.disconnect().catch(() => undefined);
}
