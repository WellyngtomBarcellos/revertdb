import { useState } from "react"
import { toast } from "sonner"
import { PlusIcon, Table2Icon, Trash2Icon } from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Separator } from "@/components/ui/separator"
import { api } from "@/api"
import type { Health, TrackedTable } from "@/types"

interface Props {
  health: Health | null
  tables: TrackedTable[]
  onRefresh: () => void
}

export function SettingsPage({ health, tables, onRefresh }: Props) {
  const [busy, setBusy] = useState(false)
  const [newTable, setNewTable] = useState("")
  const [newSchema, setNewSchema] = useState("")

  const connected = health?.connected ?? false

  async function handleTrack() {
    const bare = newTable.trim()
    if (!bare) return
    setBusy(true)
    try {
      await api.track([bare], newSchema.trim() || health?.database || undefined)
      toast.success("Tracking ativado", {
        description: `${bare} será monitorado.`,
      })
      setNewTable("")
      setNewSchema("")
      onRefresh()
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e)
      toast.error("Falha ao ativar tracking", { description: message })
    } finally {
      setBusy(false)
    }
  }

  async function handleUntrack(schema: string, table: string) {
    setBusy(true)
    try {
      await api.untrack([table], schema || undefined)
      toast.success("Tracking desativado", {
        description: `${schema}.${table}`,
      })
      onRefresh()
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e)
      toast.error("Falha ao desativar tracking", { description: message })
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="flex flex-col gap-6">
      <Card>
        <CardHeader>
          <CardTitle className="text-sm font-medium">Conexão</CardTitle>
          <CardDescription>
            Estado da conexão com o banco monitorado
          </CardDescription>
        </CardHeader>
        <CardContent>
          <div className="flex flex-wrap items-center gap-3">
            <Badge variant={connected ? "default" : "destructive"}>
              <span
                className={`size-2 rounded-full ${connected ? "bg-emerald-500" : "bg-destructive"}`}
              />
              {connected ? "Conectado" : "Desconectado"}
            </Badge>
            <span className="text-sm text-muted-foreground">
              Banco:{" "}
              <span className="font-mono">{health?.database ?? "—"}</span>
            </span>
            <span className="text-sm text-muted-foreground">
              Tabelas monitoradas:{" "}
              <span className="font-mono">{health?.tracked ?? 0}</span>
            </span>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-sm font-medium">Tracking</CardTitle>
          <CardDescription>
            Tabelas monitoradas com captura de mudanças
          </CardDescription>
        </CardHeader>
        <CardContent className="grid gap-4">
          {tables.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              Nenhuma tabela monitorada.
            </p>
          ) : (
            <ul className="grid gap-2">
              {tables.map((t) => (
                <li
                  key={`${t.schema}.${t.table}`}
                  className="flex items-center justify-between gap-3 rounded-lg border px-3 py-2"
                >
                  <div className="flex items-center gap-2">
                    <Table2Icon className="size-4 text-muted-foreground" />
                    <span className="font-mono text-sm">
                      {t.schema}.{t.table}
                    </span>
                  </div>
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={busy}
                    onClick={() => void handleUntrack(t.schema, t.table)}
                  >
                    <Trash2Icon />
                    Desativar
                  </Button>
                </li>
              ))}
            </ul>
          )}

          <Separator />

          <div className="grid gap-2 sm:grid-cols-2">
            <div className="grid gap-1.5">
              <Label htmlFor="st-table">Tabela</Label>
              <Input
                id="st-table"
                placeholder="ex.: denuncias"
                value={newTable}
                onChange={(e) => setNewTable(e.target.value)}
              />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="st-schema">Schema</Label>
              <Input
                id="st-schema"
                placeholder={health?.database ?? "public"}
                value={newSchema}
                onChange={(e) => setNewSchema(e.target.value)}
              />
            </div>
          </div>
          <Button
            size="sm"
            onClick={() => void handleTrack()}
            disabled={busy || !newTable.trim()}
          >
            <PlusIcon />
            Ativar tracking
          </Button>
        </CardContent>
      </Card>
    </div>
  )
}
