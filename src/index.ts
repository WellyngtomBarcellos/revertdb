// RevertDB — A version history for your database.

export { RevertDB } from './core/RevertDB';
export type { RevertDBConfig } from './core/RevertDB';

export { MySQLDriver } from './drivers/mysql/MySQLDriver';
export { MySQLForeignKeyInspector } from './drivers/mysql/MySQLForeignKeyInspector';
export type { ForeignKeyInspector, TableRef } from './drivers/mysql/MySQLForeignKeyInspector';
export { MySQLInspector } from './drivers/mysql/MySQLInspector';
export { MySQLTriggerManager } from './drivers/mysql/MySQLTriggerManager';
export type {
  MySQLConnectionOptions,
  NormalizedMySQLConnectionOptions,
} from './drivers/mysql/connectionOptions';

export { MySQLHistoryRepository } from './history/HistoryRepository';
export { HistoryManager } from './history/HistoryManager';
export type { RegistryReader, ChangeReader } from './history/HistoryManager';

export { ChangeRecorder } from './tracking/ChangeRecorder';
export { ChangeManager } from './core/ChangeManager';
export type { ChangeManagerDeps } from './core/ChangeManager';
export { deriveEncoding, stateExpression } from './tracking/columnEncoding';
export type { StateEncoding } from './tracking/columnEncoding';
export {
  buildCreateTriggerStatements,
  buildDropTriggerStatements,
  triggerName,
  CHANGESETS_TABLE,
  HISTORY_SCHEMA,
  HISTORY_TABLE,
} from './tracking/ChangeCapture';

export { UndoManager } from './undo/UndoManager';
export type { UndoChangeReader } from './undo/UndoManager';
export { UndoExecutor } from './undo/UndoExecutor';
export type {
  BatchConflictMode,
  BatchEntryResult,
  BatchUndoExecutor,
  UndoEntry,
} from './undo/UndoExecutor';
export { ChangeSetManager } from './undo/ChangeSetManager';
export type { ChangeSetHistory, ForeignKeySource } from './undo/ChangeSetManager';
export { orderChangesForUndo } from './undo/changeSetOrder';
export {
  alreadyRevertedConflict,
  buildPreview,
  compensatingActionFor,
  projectedState,
} from './undo/preview';
export { detectConflict, diffColumns } from './undo/ConflictDetector';
export type { ConflictDetectionInput } from './undo/ConflictDetector';
export {
  buildCompensation,
  buildStateReadSql,
  primaryKeyParams,
  readCurrentState,
  toSqlParam,
} from './undo/statements';
export type { CompensatingStatement } from './undo/statements';
export type {
  CompensatingAction,
  ConflictReason,
  UndoConflict,
  UndoOptions,
  UndoPreview,
  UndoStrategy,
} from './undo/types';

export type {
  Change,
  ChangeOperation,
  ChangeSet,
  ColumnValue,
  PrimaryKey,
  RowImage,
} from './models/Change';

export type { FkRelation } from './models/FkRelation';

export type { ColumnMetadata, TableMetadata, TrackedTableRef } from './models/TableMetadata';

export type {
  ChangeTracker,
  DatabaseDriver,
  HistoryQuery,
  HistoryRepository,
  QueryResult,
  SqlExecutor,
  TrackOptions,
  TransactionContext,
} from './contracts';

export {
  RevertDBError,
  ConfigurationError,
  ValidationError,
  ConnectionError,
  QueryError,
  TrackingError,
  TableNotFoundError,
  ConflictError,
  UndoNotFoundError,
} from './exceptions';

export {
  assertIdentifier,
  isValidIdentifier,
  quoteIdentifier,
  quoteQualifiedName,
  splitQualifiedName,
} from './utils/sqlIdentifiers';
