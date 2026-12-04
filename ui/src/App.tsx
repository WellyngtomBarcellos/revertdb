import { useCallback, useEffect, useState } from 'react';
import { ApiError, api, type ChangeFilters } from './api';
import type { Change, Health, TrackedTable, UndoPreview } from './types';
import Filters from './components/Filters';
import ChangeList from './components/ChangeList';
import ChangeDetail, { type Feedback } from './components/ChangeDetail';

const DEFAULT_FILTERS: ChangeFilters = { limit: 200 };

function messageOf(error: unknown): string {
  if (error instanceof ApiError) {
    return error.conflict ? `${error.conflict.reason}: ${error.conflict.message}` : error.message;
  }
  if (error instanceof Error) return error.message;
  return String(error);
}

interface Detail {
  change: Change;
  preview: UndoPreview | null;
}

export default function App() {
  const [health, setHealth] = useState<Health | null>(null);
  const [tables, setTables] = useState<TrackedTable[]>([]);
  const [filters, setFilters] = useState<ChangeFilters>(DEFAULT_FILTERS);
  const [changes, setChanges] = useState<Change[]>([]);
  const [loading, setLoading] = useState(true);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<Detail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<Feedback | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadChanges = useCallback(async () => {
    setLoading(true);
    try {
      setChanges(await api.changes(filters));
      setError(null);
    } catch (e) {
      setError(messageOf(e));
    } finally {
      setLoading(false);
    }
  }, [filters]);

  const loadDetail = useCallback(async (id: string) => {
    setDetailLoading(true);
    try {
      setDetail(await api.change(id));
      setError(null);
    } catch (e) {
      setError(messageOf(e));
    } finally {
      setDetailLoading(false);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const h = await api.health();
        if (!cancelled) setHealth(h);
      } catch (e) {
        if (!cancelled) setError(messageOf(e));
      }
      try {
        const t = await api.tables();
        if (!cancelled) setTables(t);
      } catch {
        /* lista de tabelas é opcional */
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    void loadChanges();
  }, [loadChanges]);

  useEffect(() => {
    if (selectedId) void loadDetail(selectedId);
    else setDetail(null);
  }, [selectedId, loadDetail]);

  async function handleUndo(strategy: 'abort' | 'force') {
    if (!selectedId) return;
    setBusy(true);
    setFeedback(null);
    try {
      const result = await api.undo(selectedId, strategy);
      setFeedback({
        kind: 'ok',
        text: `Mudança restaurada com sucesso. Ação aplicada: ${result.compensatingAction}.`,
      });
      await loadDetail(selectedId);
      await loadChanges();
    } catch (e) {
      setFeedback({ kind: 'err', text: messageOf(e) });
      await loadDetail(selectedId);
    } finally {
      setBusy(false);
    }
  }

  const connected = health?.connected ?? false;

  return (
    <div className="app">
      <header className="header">
        <div className="brand">
          <img src="https://i.ibb.co/1kDBsqt/logo-color-complete-2.png" alt="" />
        </div>
        <div className="header-meta">
          <span className="pill">
            <span className={`dot${connected ? '' : ' off'}`} />
            {connected ? (health?.database ?? 'conectado') : 'desconectado'}
          </span>
          <span className="pill">{tables.length} tabela(s) monitorada(s)</span>
          <span className="pill">{health?.tracked ?? changes.length} mudança(s)</span>
        </div>
      </header>

      <Filters
        filters={filters}
        tables={tables}
        onChange={setFilters}
        onRefresh={() => void loadChanges()}
        onReset={() => setFilters(DEFAULT_FILTERS)}
      />

      {error && (
        <div className="banner banner-err">
          <span>{error}</span>
          <button type="button" className="btn btn-sm" onClick={() => setError(null)}>
            Fechar
          </button>
        </div>
      )}

      <div className="main">
        <section className="panel">
          <div className="panel-head">
            Histórico <span className="count">{changes.length} registro(s)</span>
          </div>
          <div className="panel-body">
            <ChangeList
              changes={changes}
              selectedId={selectedId}
              loading={loading}
              onSelect={(id) => {
                setFeedback(null);
                setSelectedId(id);
              }}
            />
          </div>
        </section>

        <section className="panel">
          <div className="panel-head">Detalhe da mudança</div>
          <div className="panel-body">
            {detailLoading && !detail ? (
              <div className="loading">Carregando detalhe…</div>
            ) : detail ? (
              <ChangeDetail
                key={detail.change.id}
                change={detail.change}
                preview={detail.preview}
                busy={busy}
                feedback={feedback}
                onUndo={(strategy) => void handleUndo(strategy)}
                onDismissFeedback={() => setFeedback(null)}
              />
            ) : (
              <div className="empty">
                <strong>Selecione uma mudança</strong>
                Clique em um item da lista para ver os dados antes/depois e restaurar.
              </div>
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
