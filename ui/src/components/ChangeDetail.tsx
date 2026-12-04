import { useState } from 'react';
import type { Change, ConflictReason, UndoPreview } from '../types';
import DiffView from './DiffView';

const REASON_LABELS: Record<ConflictReason, string> = {
  ALREADY_REVERTED: 'Esta mudança já foi revertida.',
  TABLE_MISSING: 'A tabela não existe mais no banco.',
  UNTRACKED_TABLE: 'A tabela não está mais monitorada pelo RevertDB.',
  ROW_MISSING: 'O registro não existe mais — nada para restaurar.',
  ROW_EXISTS: 'O registro já existe — o DELETE não pode ser desfeito.',
  STATE_DIVERGED: 'O registro mudou depois da captura desta mudança.',
};

const FORCEABLE_REASONS: ConflictReason[] = ['ROW_MISSING', 'ROW_EXISTS', 'STATE_DIVERGED'];

const ACTION_LABELS: Record<string, string> = {
  INSERT: 'INSERT (inserir a linha de volta)',
  UPDATE: 'UPDATE (restaurar os valores anteriores)',
  DELETE: 'DELETE (remover a linha)',
};

function formatKey(key: Change['primaryKey']): string {
  if (typeof key === 'object' && key !== null) {
    return Object.entries(key)
      .map(([k, v]) => `${k}=${v}`)
      .join(', ');
  }
  return String(key);
}

function formatTime(iso: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString();
}

export interface Feedback {
  kind: 'ok' | 'err';
  text: string;
}

interface Props {
  change: Change;
  preview: UndoPreview | null;
  busy: boolean;
  feedback: Feedback | null;
  onUndo: (strategy: 'abort' | 'force') => void;
  onDismissFeedback: () => void;
}

/** Painel de detalhe: metadados, diff antes/depois e botão de restauração. */
export default function ChangeDetail({
  change,
  preview,
  busy,
  feedback,
  onUndo,
  onDismissFeedback,
}: Props) {
  const [confirming, setConfirming] = useState<'abort' | 'force' | null>(null);

  const canUndo = preview?.canUndo ?? false;
  const conflict = preview?.conflict ?? null;

  function handleAction(strategy: 'abort' | 'force') {
    setConfirming(null);
    onDismissFeedback();
    onUndo(strategy);
  }

  function renderActions() {
    if (confirming === 'abort') {
      return (
        <>
          <button
            type="button"
            className="btn btn-danger"
            disabled={busy}
            onClick={() => handleAction('abort')}
          >
            {busy ? 'Restaurando…' : 'Sim, restaurar agora'}
          </button>
          <button type="button" className="btn" disabled={busy} onClick={() => setConfirming(null)}>
            Cancelar
          </button>
        </>
      );
    }

    if (confirming === 'force') {
      return (
        <>
          <button
            type="button"
            className="btn btn-danger"
            disabled={busy}
            onClick={() => handleAction('force')}
          >
            {busy ? 'Restaurando…' : 'Sim, forçar mesmo assim'}
          </button>
          <button type="button" className="btn" disabled={busy} onClick={() => setConfirming(null)}>
            Cancelar
          </button>
        </>
      );
    }

    if (canUndo) {
      return (
        <button
          type="button"
          className="btn btn-primary"
          disabled={busy}
          onClick={() => setConfirming('abort')}
        >
          ↩ Desfazer esta mudança
        </button>
      );
    }

    if (conflict && FORCEABLE_REASONS.includes(conflict.reason)) {
      return (
        <button
          type="button"
          className="btn btn-danger"
          disabled={busy}
          onClick={() => setConfirming('force')}
        >
          ⚠ Forçar restauração
        </button>
      );
    }

    return null;
  }

  return (
    <div className="detail">
      <div className="detail-title">
        <span className={`op op-${change.operation}`}>{change.operation}</span>
        <h2>
          {change.schema}.{change.table}
        </h2>
        <span className="pill">pk: {formatKey(change.primaryKey)}</span>
      </div>

      <div className="meta-grid">
        <div className="meta-item">
          <div className="k">ID</div>
          <div className="v">{change.id}</div>
        </div>
        <div className="meta-item">
          <div className="k">Capturado em</div>
          <div className="v">{formatTime(change.timestamp)}</div>
        </div>
        <div className="meta-item">
          <div className="k">Revertido em</div>
          <div className="v">{formatTime(change.revertedAt)}</div>
        </div>
        <div className="meta-item">
          <div className="k">Usuário</div>
          <div className="v">{change.userId ?? '—'}</div>
        </div>
        <div className="meta-item">
          <div className="k">Conexão</div>
          <div className="v">{change.connectionId ?? '—'}</div>
        </div>
        <div className="meta-item">
          <div className="k">ChangeSet</div>
          <div className="v">{change.changesetId ?? '—'}</div>
        </div>
      </div>

      {feedback && (
        <div className={`callout ${feedback.kind === 'ok' ? 'callout-ok' : 'callout-err'}`}>
          <div className="callout-title">{feedback.kind === 'ok' ? '✓' : '✕'} Restauração</div>
          <div className="callout-body">{feedback.text}</div>
        </div>
      )}

      {preview && canUndo && (
        <div className="callout">
          <div className="callout-title">Pronto para desfazer</div>
          <div className="callout-body">
            Ação compensatória: <strong>{ACTION_LABELS[preview.compensatingAction]}</strong>
          </div>
        </div>
      )}

      {preview && conflict && (
        <div className="callout callout-warn">
          <div className="callout-title">⚠ Conflito: {conflict.reason}</div>
          <div className="callout-body">
            {REASON_LABELS[conflict.reason] ?? conflict.message}
            {conflict.changedColumns.length > 0 && (
              <>
                <br />
                Colunas alteradas: {conflict.changedColumns.join(', ')}
              </>
            )}
          </div>
        </div>
      )}

      <div>
        <p className="section-title">Dados alterados</p>
        <DiffView change={change} />
      </div>

      <div className="actions">
        {renderActions()}
        <span className="hint">
          {busy
            ? 'Aplicando a transação…'
            : confirming
              ? 'Confirme para executar a restauração.'
              : canUndo || (conflict && FORCEABLE_REASONS.includes(conflict.reason))
                ? 'A restauração roda em uma única transação.'
                : 'Nenhuma ação disponível para este estado.'}
        </span>
      </div>
    </div>
  );
}
