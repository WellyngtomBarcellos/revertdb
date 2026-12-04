import type { ChangeFilters } from '../api';

interface Props {
  filters: ChangeFilters;
  tables: { schema: string; table: string }[];
  onChange: (next: ChangeFilters) => void;
  onRefresh: () => void;
  onReset: () => void;
}

/** Barra de filtros acima da lista. */
export default function Filters({ filters, tables, onChange, onRefresh, onReset }: Props) {
  function set(patch: Partial<ChangeFilters>) {
    onChange({ ...filters, ...patch });
  }

  return (
    <div className="toolbar">
      <div className="field">
        <label htmlFor="f-table">Tabela</label>
        <select
          id="f-table"
          value={filters.table ?? ''}
          onChange={(e) => set({ table: e.target.value || undefined })}
        >
          <option value="">Todas</option>
          {tables.map((t) => {
            const full = `${t.schema}.${t.table}`;
            return (
              <option key={full} value={full}>
                {full}
              </option>
            );
          })}
        </select>
      </div>

      <div className="field">
        <label htmlFor="f-record">Registro (pk)</label>
        <input
          id="f-record"
          type="text"
          placeholder="ex.: 42"
          value={filters.recordId ?? ''}
          onChange={(e) => set({ recordId: e.target.value || undefined })}
          onKeyDown={(e) => {
            if (e.key === 'Enter') onRefresh();
          }}
        />
      </div>

      <div className="field">
        <label htmlFor="f-from">De</label>
        <input
          id="f-from"
          type="datetime-local"
          value={filters.from ?? ''}
          onChange={(e) => set({ from: e.target.value || undefined })}
        />
      </div>

      <div className="field">
        <label htmlFor="f-to">Até</label>
        <input
          id="f-to"
          type="datetime-local"
          value={filters.to ?? ''}
          onChange={(e) => set({ to: e.target.value || undefined })}
        />
      </div>

      <div className="field">
        <label htmlFor="f-user">Usuário</label>
        <input
          id="f-user"
          type="text"
          placeholder="ex.: root"
          value={filters.userId ?? ''}
          onChange={(e) => set({ userId: e.target.value || undefined })}
          onKeyDown={(e) => {
            if (e.key === 'Enter') onRefresh();
          }}
        />
      </div>

      <label className="check">
        <input
          type="checkbox"
          checked={filters.activeOnly ?? false}
          onChange={(e) => set({ activeOnly: e.target.checked || undefined })}
        />
        Só não revertidas
      </label>

      <button type="button" className="btn btn-push" onClick={onRefresh}>
        ↻ Atualizar
      </button>
      <button type="button" className="btn" onClick={onReset}>
        Limpar
      </button>
    </div>
  );
}
