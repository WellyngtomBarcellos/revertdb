import { CheckIcon, ClipboardCopyIcon, EyeIcon, Undo2Icon } from "lucide-react"
import { Badge } from "@/components/ui/badge"
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuShortcut,
  ContextMenuTrigger,
} from "@/components/ui/context-menu"
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty"
import { ScrollArea } from "@/components/ui/scroll-area"
import { Skeleton } from "@/components/ui/skeleton"
import type { Change, ChangeOperation } from "@/types"
import { formatKey, relativeTime } from "@/lib/format"

const OP_BADGE: Record<ChangeOperation, string> = {
  INSERT:
    "border-transparent! bg-emerald-500/12 text-emerald-700! dark:text-emerald-400!",
  UPDATE: "border-transparent! bg-sky-500/12 text-sky-700! dark:text-sky-400!",
  DELETE:
    "border-transparent! bg-rose-500/12 text-rose-700! dark:text-rose-400!",
}

interface Props {
  changes: Change[]
  selectedId: string | null
  loading: boolean
  onSelect: (id: string) => void
  onUndo: (id: string) => void
}

export function ChangeList({
  changes,
  selectedId,
  loading,
  onSelect,
  onUndo,
}: Props) {
  if (loading && changes.length === 0) {
    return (
      <div className="flex flex-col gap-2 p-4">
        {Array.from({ length: 8 }).map((_, i) => (
          <div key={i} className="flex items-center gap-3">
            <Skeleton className="h-5 w-16 rounded-full" />
            <div className="flex-1 space-y-1.5">
              <Skeleton className="h-3.5 w-2/3" />
              <Skeleton className="h-3 w-1/3" />
            </div>
          </div>
        ))}
      </div>
    )
  }

  if (changes.length === 0) {
    return (
      <div className="flex h-full items-center justify-center p-6">
        <Empty>
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <ClipboardCopyIcon />
            </EmptyMedia>
            <EmptyTitle>Nenhuma mudança encontrada</EmptyTitle>
            <EmptyDescription>
              Ajuste os filtros ou faça uma alteração em uma tabela monitorada.
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      </div>
    )
  }

  return (
    <ScrollArea className="h-full">
      <ul className="divide-y">
        {changes.map((change) => {
          const reverted = change.revertedAt !== null
          const selected = change.id === selectedId

          return (
            <li key={change.id}>
              <ContextMenu>
                <ContextMenuTrigger asChild>
                  <button
                    type="button"
                    onClick={() => onSelect(change.id)}
                    aria-current={selected || undefined}
                    className={`flex w-full items-start gap-3 px-4 py-3 text-left transition-colors outline-none hover:bg-accent focus-visible:bg-accent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring ${
                      selected ? "bg-accent" : ""
                    }`}
                  >
                    <Badge
                      variant="outline"
                      className={`mt-0.5 font-mono ${OP_BADGE[change.operation]}`}
                    >
                      {change.operation}
                    </Badge>

                    <span className="min-w-0 flex-1">
                      <span className="flex items-center gap-2">
                        <span className="truncate text-sm font-medium">
                          {change.schema}.{change.table}
                        </span>
                        {reverted && (
                          <Badge
                            variant="outline"
                            className="border-transparent! bg-muted text-muted-foreground!"
                          >
                            revertida
                          </Badge>
                        )}
                      </span>
                      <span className="mt-0.5 block truncate font-mono text-xs text-muted-foreground">
                        pk: {formatKey(change.primaryKey)}
                      </span>
                    </span>

                    <span className="shrink-0 text-right text-xs text-muted-foreground">
                      {relativeTime(change.timestamp)}
                    </span>
                  </button>
                </ContextMenuTrigger>

                <ContextMenuContent>
                  <ContextMenuItem onSelect={() => onSelect(change.id)}>
                    <EyeIcon />
                    Ver detalhe
                    <ContextMenuShortcut>↵</ContextMenuShortcut>
                  </ContextMenuItem>
                  <ContextMenuItem
                    onSelect={() =>
                      void navigator.clipboard.writeText(change.id)
                    }
                  >
                    <ClipboardCopyIcon />
                    Copiar ID
                  </ContextMenuItem>
                  <ContextMenuItem
                    onSelect={() =>
                      void navigator.clipboard.writeText(
                        formatKey(change.primaryKey)
                      )
                    }
                  >
                    <CheckIcon />
                    Copiar chave primária
                  </ContextMenuItem>
                  <ContextMenuSeparator />
                  <ContextMenuItem
                    disabled={reverted}
                    onSelect={() => onUndo(change.id)}
                    variant="destructive"
                  >
                    <Undo2Icon />
                    Desfazer mudança
                  </ContextMenuItem>
                </ContextMenuContent>
              </ContextMenu>
            </li>
          )
        })}
      </ul>
      {loading && (
        <div className="flex items-center justify-center gap-2 py-3 text-xs text-muted-foreground">
          Atualizando…
        </div>
      )}
      <div className="h-2" />
    </ScrollArea>
  )
}

export function ChangeListHeader({ count }: { count: number }) {
  return (
    <div className="flex h-11 shrink-0 items-center justify-between border-b px-4">
      <h2 className="text-sm font-medium">Histórico</h2>
      <Badge variant="outline" className="font-normal text-muted-foreground">
        {count} registro(s)
      </Badge>
    </div>
  )
}
