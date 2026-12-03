// Loads `.env` (if present) before any test runs, so REVERTDB_TEST_* can be
// overridden without editing code. Defaults live in tests/helpers/testDatabase.ts.
import 'dotenv/config';
