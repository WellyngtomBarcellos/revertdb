import type { Change } from '../types';

function formatValue(value: unknown): string {
  if (value === null || value === undefined) return 'NULL';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return JSON.stringify(value);
}

function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a === null || b === null || a === undefined || b === undefined) return false;
  if (typeof a === 'object' || typeof b === 'object') {
    return JSON.stringify(a) === JSON.stringify(b);
  }
  return false;
}

interface Props {
  change: Change;
}

/** Tabela antes/depois das colunas afetadas pela mudança. */
export default function DiffView({ change }: Props) {
  const before = change.previousState ?? null;
  const after = change.newState ?? null;

  const keys = [...new Set([...Object.keys(before ?? {}), ...Object.keys(after ?? {})])].sort(
    (a, b) => a.localeCompare(b),
  );

  if (keys.length === 0) {
    return (
      <div className="diff">
        <div className="empty">Nenhuma coluna capturada para esta mudança.</div>
      </div>
    );
  }

  return (
    <div className="diff">
      <table>
        <thead>
          <tr>
            <th className="col-name">Coluna</th>
            <th>Antes</th>
            <th>Depois</th>
          </tr>
        </thead>
        <tbody>
          {keys.map((key) => {
            const prev = before ? before[key] : undefined;
            const next = after ? after[key] : undefined;
            const changed = !sameValue(prev, next);

            return (
              <tr key={key} className={changed ? 'changed' : undefined}>
                <td className="col-name">{key}</td>
                <td className={changed ? 'cell-before' : undefined}>
                  {before === null ? (
                    <span className="cell-null">—</span>
                  ) : prev === null ? (
                    <span className="cell-null">NULL</span>
                  ) : (
                    formatValue(prev)
                  )}
                </td>
                <td className={changed ? 'cell-after' : undefined}>
                  {after === null ? (
                    <span className="cell-null">—</span>
                  ) : next === null ? (
                    <span className="cell-null">NULL</span>
                  ) : (
                    formatValue(next)
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
