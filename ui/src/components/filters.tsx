import { RotateCcwIcon, SearchIcon, XIcon } from "lucide-react"
import type { ChangeFilters } from "@/api"
import { Button } from "@/components/ui/button"
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import {
  Combobox,
  ComboboxContent,
  ComboboxEmpty,
  ComboboxInput,
  ComboboxItem,
  ComboboxList,
} from "@/components/ui/combobox"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Switch } from "@/components/ui/switch"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import type { TrackedTable } from "@/types"
import { DatePicker } from "@/components/date-picker"

interface FiltersProps {
  filters: ChangeFilters
  tables: TrackedTable[]
  onChange: (next: ChangeFilters) => void
  onRefresh: () => void
  onReset: () => void
}

function FiltersFields({
  filters,
  tables,
  onChange,
  onRefresh,
}: Omit<FiltersProps, "onReset">) {
  function set(patch: Partial<ChangeFilters>) {
    onChange({ ...filters, ...patch })
  }

  const tableNames = tables.map((t) => `${t.schema}.${t.table}`)

  return (
    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
      <div className="grid gap-1.5">
        <Label htmlFor="f-table" className="text-xs text-muted-foreground">
          Tabela
        </Label>
        <Combobox
          items={tableNames}
          value={filters.table ?? ""}
          onValueChange={(value) => set({ table: value || undefined })}
        >
          <ComboboxInput
            id="f-table"
            placeholder="Todas as tabelas"
            showClear
            className="w-full"
          />
          <ComboboxContent>
            <ComboboxEmpty>Nenhuma tabela monitorada.</ComboboxEmpty>
            <ComboboxList>
              {(item) => (
                <ComboboxItem key={item} value={item}>
                  {item}
                </ComboboxItem>
              )}
            </ComboboxList>
          </ComboboxContent>
        </Combobox>
      </div>

      <div className="grid gap-1.5">
        <Label htmlFor="f-record" className="text-xs text-muted-foreground">
          Registro (chave primária)
        </Label>
        <Input
          id="f-record"
          placeholder="ex.: 42"
          value={filters.recordId ?? ""}
          onChange={(e) => set({ recordId: e.target.value || undefined })}
          onKeyDown={(e) => {
            if (e.key === "Enter") onRefresh()
          }}
        />
      </div>

      <div className="grid gap-1.5">
        <Label htmlFor="f-user" className="text-xs text-muted-foreground">
          Usuário
        </Label>
        <Input
          id="f-user"
          placeholder="ex.: root"
          value={filters.userId ?? ""}
          onChange={(e) => set({ userId: e.target.value || undefined })}
          onKeyDown={(e) => {
            if (e.key === "Enter") onRefresh()
          }}
        />
      </div>

      <div className="grid gap-1.5">
        <Label className="text-xs text-muted-foreground">Período</Label>
        <div className="flex w-full items-center gap-2">
          <DatePicker
            value={filters.from}
            onChange={(value) => set({ from: value })}
            placeholder="De"
            time="00:00"
            className="min-w-0 flex-1"
          />
          <span className="text-muted-foreground">–</span>
          <DatePicker
            value={filters.to}
            onChange={(value) => set({ to: value })}
            placeholder="Até"
            time="23:59"
            className="min-w-0 flex-1"
          />
        </div>
      </div>

      <div className="flex items-center justify-between gap-3 rounded-lg border px-3 py-2 sm:col-span-2 xl:col-span-4">
        <div className="grid gap-0.5">
          <Label htmlFor="f-active" className="text-sm font-medium">
            Somente mudanças não revertidas
          </Label>
          <p className="text-xs text-muted-foreground">
            Oculta restaurações já aplicadas na lista.
          </p>
        </div>
        <Switch
          id="f-active"
          checked={filters.activeOnly ?? false}
          onCheckedChange={(checked) =>
            set({ activeOnly: checked || undefined })
          }
        />
      </div>

      <div className="flex items-center gap-2 text-xs text-muted-foreground sm:col-span-2 xl:col-span-4">
        <RotateCcwIcon className="size-3" />
        Pressione Enter em um campo ou clique em Aplicar para recarregar.
      </div>
    </div>
  )
}

export function Filters({
  filters,
  tables,
  onChange,
  onRefresh,
  onReset,
}: FiltersProps) {
  const hasFilters =
    (filters.table ?? "") !== "" ||
    (filters.recordId ?? "") !== "" ||
    (filters.userId ?? "") !== "" ||
    (filters.from ?? "") !== "" ||
    (filters.to ?? "") !== "" ||
    (filters.activeOnly ?? false)

  return (
    <Card className="gap-4">
      <CardHeader>
        <div>
          <CardTitle className="text-sm font-medium">Filtros</CardTitle>
          <CardDescription>Refine o histórico capturado</CardDescription>
        </div>
        <CardAction className="flex items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            onClick={onReset}
            disabled={!hasFilters}
          >
            <XIcon />
            Limpar
          </Button>
          <Button size="sm" onClick={onRefresh}>
            <SearchIcon />
            Aplicar
          </Button>
        </CardAction>
      </CardHeader>

      <CardContent>
        <FiltersFields
          filters={filters}
          tables={tables}
          onChange={onChange}
          onRefresh={onRefresh}
        />
      </CardContent>
    </Card>
  )
}

export function FiltersDialog({
  filters,
  tables,
  onChange,
  onRefresh,
  onReset,
  open,
  onOpenChange,
}: FiltersProps & {
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const hasFilters =
    (filters.table ?? "") !== "" ||
    (filters.recordId ?? "") !== "" ||
    (filters.userId ?? "") !== "" ||
    (filters.from ?? "") !== "" ||
    (filters.to ?? "") !== "" ||
    (filters.activeOnly ?? false)

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Filtros</DialogTitle>
          <DialogDescription>Refine o histórico capturado</DialogDescription>
        </DialogHeader>
        <FiltersFields
          filters={filters}
          tables={tables}
          onChange={onChange}
          onRefresh={onRefresh}
        />
        <div className="flex justify-end gap-2">
          <Button
            variant="outline"
            size="sm"
            onClick={onReset}
            disabled={!hasFilters}
          >
            <XIcon />
            Limpar
          </Button>
          <Button
            size="sm"
            onClick={() => {
              onRefresh()
              onOpenChange(false)
            }}
          >
            <SearchIcon />
            Aplicar
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}
