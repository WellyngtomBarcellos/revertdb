import type { Change } from '../types';

function formatKey(key: Change['primaryKey']): string {
  if (typeof key === 'object' && key !== null) {
    return Object.entries(key)
      .map(([k, v]) => `${k}=${v}`)
      .join(', ');
  }
  return String(key);
}

function formatTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString(undefined, {
    day: '2-digit',
    month: '2-digit',
    year: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

interface Props {
  changes: Change[];
  selectedId: string | null;
  loading: boolean;
  onSelect: (id: string) => void;
}

/** Lista vertical das mudanças capturadas. */
export default function ChangeList({ changes, selectedId, loading, onSelect }: Props) {
  if (loading && changes.length === 0) {
    return <div className="loading">Carregando histórico…</div>;
  }

  if (changes.length === 0) {
    return (
      <div className="empty">
        <strong>Nenhuma mudança encontrada</strong>
        Ajuste os filtros ou faça uma alteração em uma tabela monitorada.
      </div>
    );
  }

  return (
    <div>
      {changes.map((change) => {
        const reverted = change.revertedAt !== null;
        return (
          <button
            key={change.id}
            type="button"
            className={`change-row${change.id === selectedId ? ' active' : ''}`}
            onClick={() => onSelect(change.id)}
          >
            <span className={`op op-${change.operation}`}>{change.operation}</span>
            <span className="row-main">
              <span className={`row-table${reverted ? ' badge-reverted' : ''}`}>
                {change.schema}.{change.table}
              </span>
              <span className="row-sub">pk: {formatKey(change.primaryKey)}</span>
            </span>
            <span className="row-time">{formatTime(change.timestamp)}</span>
          </button>
        );
      })}
    </div>
  );
}
