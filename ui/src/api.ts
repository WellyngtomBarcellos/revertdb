import type {
  ApiErrorBody,
  Change,
  Health,
  TrackedTable,
  UndoPreview,
} from "./types"

/** Erro de API com status e conflito opcional. */
export class ApiError extends Error {
  readonly status: number
  readonly conflict: UndoPreview["conflict"]

  constructor(
    message: string,
    status: number,
    conflict: UndoPreview["conflict"] = null
  ) {
    super(message)
    this.name = "ApiError"
    this.status = status
    this.conflict = conflict
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, {
    headers: { "content-type": "application/json" },
    ...init,
  })

  const body = (await res.json().catch(() => null)) as T | ApiErrorBody | null

  if (!res.ok) {
    const err = body as ApiErrorBody | null
    throw new ApiError(
      err?.error ?? `HTTP ${res.status}`,
      res.status,
      err?.conflict ?? null
    )
  }

  return body as T
}

/** Parâmetros de filtro da lista. */
export interface ChangeFilters {
  table?: string
  recordId?: string
  from?: string
  to?: string
  userId?: string
  changesetId?: string
  activeOnly?: boolean
  limit?: number
  offset?: number
}

export const api = {
  health: () => request<Health>("/api/health"),

  tables: () => request<TrackedTable[]>("/api/tables"),

  changes: (filters: ChangeFilters) => {
    const q = new URLSearchParams()
    for (const [key, value] of Object.entries(filters)) {
      if (value === undefined || value === "" || value === null) continue
      q.set(key, String(value))
    }
    const qs = q.toString()
    return request<Change[]>(`/api/changes${qs ? `?${qs}` : ""}`)
  },

  change: (id: string) =>
    request<{ change: Change; preview: UndoPreview | null }>(
      `/api/changes/${encodeURIComponent(id)}`
    ),

  undo: (id: string, strategy?: "abort" | "force") =>
    request<UndoPreview>(`/api/changes/${encodeURIComponent(id)}/undo`, {
      method: "POST",
      body: JSON.stringify(strategy ? { strategy } : {}),
    }),

  track: (tables: string[], schema?: string) =>
    request<{ ok: boolean }>("/api/tables", {
      method: "POST",
      body: JSON.stringify({ tables, schema }),
    }),

  untrack: (tables: string[], schema?: string) =>
    request<{ ok: boolean }>("/api/tables", {
      method: "DELETE",
      body: JSON.stringify({ tables, schema }),
    }),
}
