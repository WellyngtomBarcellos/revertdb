import {
  CheckIcon,
  FilterIcon,
  HistoryIcon,
  RefreshCwIcon,
  Table2Icon,
  Undo2Icon,
  XIcon,
} from "lucide-react"
import type { ChangeFilters } from "@/api"
import {
  Command,
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
  CommandShortcut,
} from "@/components/ui/command"
import type { Change, TrackedTable } from "@/types"
import { formatKey, relativeTime } from "@/lib/format"

interface Props {
  open: boolean
  onOpenChange: (open: boolean) => void
  tables: TrackedTable[]
  changes: Change[]
  filters: ChangeFilters
  onSelectTable: (table: string | undefined) => void
  onSetFilters: (next: ChangeFilters) => void
  onRefresh: () => void
  onSelectChange: (id: string) => void
}

export function CommandPalette({
  open,
  onOpenChange,
  tables,
  changes,
  filters,
  onSelectTable,
  onSetFilters,
  onRefresh,
  onSelectChange,
}: Props) {
  const activeOnly = filters.activeOnly ?? false

  return (
    <CommandDialog
      open={open}
      onOpenChange={onOpenChange}
      title="Paleta de comandos"
      description="Busque mudanças, tabelas e ações"
    >
      <Command loop>
        <CommandInput placeholder="Buscar mudanças, tabelas, ações…" />
        <CommandList>
          <CommandEmpty>Nada encontrado.</CommandEmpty>

          <CommandGroup heading="Ações">
            <CommandItem
              onSelect={() => {
                onSetFilters({ limit: 200 })
                onOpenChange(false)
              }}
            >
              <XIcon />
              Limpar todos os filtros
            </CommandItem>
            <CommandItem
              onSelect={() => {
                onRefresh()
                onOpenChange(false)
              }}
            >
              <RefreshCwIcon />
              Atualizar histórico
              <CommandShortcut>R</CommandShortcut>
            </CommandItem>
            <CommandItem
              onSelect={() => {
                onSetFilters({
                  ...filters,
                  activeOnly: !activeOnly || undefined,
                })
                onOpenChange(false)
              }}
            >
              {activeOnly ? <CheckIcon /> : <FilterIcon />}
              {activeOnly
                ? "Mostrar todas as mudanças"
                : "Somente não revertidas"}
            </CommandItem>
          </CommandGroup>

          <CommandSeparator />

          <CommandGroup heading="Tabelas">
            <CommandItem
              onSelect={() => {
                onSelectTable(undefined)
                onOpenChange(false)
              }}
            >
              <HistoryIcon />
              Histórico completo
            </CommandItem>
            {tables.map((t) => {
              const full = `${t.schema}.${t.table}`
              return (
                <CommandItem
                  key={full}
                  value={full}
                  onSelect={() => {
                    onSelectTable(full)
                    onOpenChange(false)
                  }}
                >
                  <Table2Icon />
                  {full}
                  {filters.table === full && (
                    <CommandShortcut>ativo</CommandShortcut>
                  )}
                </CommandItem>
              )
            })}
          </CommandGroup>

          {changes.length > 0 && (
            <>
              <CommandSeparator />
              <CommandGroup heading="Mudanças recentes">
                {changes.slice(0, 12).map((change) => (
                  <CommandItem
                    key={change.id}
                    value={`${change.id} ${change.schema}.${change.table} ${formatKey(change.primaryKey)}`}
                    onSelect={() => {
                      onSelectChange(change.id)
                      onOpenChange(false)
                    }}
                  >
                    <Undo2Icon
                      className={
                        change.revertedAt ? "text-muted-foreground" : undefined
                      }
                    />
                    <span className="truncate">
                      {change.schema}.{change.table}
                    </span>
                    <span className="truncate font-mono text-xs text-muted-foreground">
                      {formatKey(change.primaryKey)}
                    </span>
                    <CommandShortcut>
                      {relativeTime(change.timestamp)}
                    </CommandShortcut>
                  </CommandItem>
                ))}
              </CommandGroup>
            </>
          )}
        </CommandList>
      </Command>
    </CommandDialog>
  )
}
