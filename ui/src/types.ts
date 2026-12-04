/** Tipo de operação DML capturada. */
export type ChangeOperation = 'INSERT' | 'UPDATE' | 'DELETE';

/** Chave primária do registro afetado. */
export type PrimaryKey = string | number | Record<string, string | number>;

/** Imagem de linha: coluna -> valor (JSON). */
export type RowImage = Record<string, unknown>;

/** Mudança capturada. */
export interface Change {
  id: string;
  changesetId: string | null;
  schema: string;
  table: string;
  primaryKey: PrimaryKey;
  operation: ChangeOperation;
  previousState: RowImage | null;
  newState: RowImage | null;
  timestamp: string;
  userId: string | null;
  connectionId: number | null;
  revertedAt: string | null;
}

/** Motivo de conflito do undo. */
export type ConflictReason =
  | 'ALREADY_REVERTED'
  | 'TABLE_MISSING'
  | 'UNTRACKED_TABLE'
  | 'ROW_MISSING'
  | 'ROW_EXISTS'
  | 'STATE_DIVERGED';

/** Conflito impedindo o undo. */
export interface UndoConflict {
  reason: ConflictReason;
  message: string;
  changedColumns: string[];
}

/** Ação compensatória que o undo executaria. */
export type CompensatingAction = 'INSERT' | 'UPDATE' | 'DELETE';

/** Resultado do preview/undo. */
export interface UndoPreview {
  change: Change;
  compensatingAction: CompensatingAction;
  canUndo: boolean;
  conflict: UndoConflict | null;
  currentState: RowImage | null;
  stateAfterUndo: RowImage | null;
}

/** Tabela monitorada. */
export interface TrackedTable {
  schema: string;
  table: string;
}

/** Resposta do /api/health. */
export interface Health {
  ok: boolean;
  connected: boolean;
  database: string | null;
  tracked: number;
}

/** Erro da API. */
export interface ApiErrorBody {
  error: string;
  code?: string;
  conflict?: UndoConflict | null;
}
