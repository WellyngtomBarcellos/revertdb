import type { Change } from "@/types"
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@/components/ui/empty"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import { formatValue, sameValue } from "@/lib/format"

interface Props {
  change: Change
}

export function DiffView({ change }: Props) {
  const before = change.previousState ?? null
  const after = change.newState ?? null

  const keys = [
    ...new Set([...Object.keys(before ?? {}), ...Object.keys(after ?? {})]),
  ].sort((a, b) => a.localeCompare(b))

  if (keys.length === 0) {
    return (
      <Empty>
        <EmptyHeader>
          <EmptyTitle>Sem colunas capturadas</EmptyTitle>
          <EmptyDescription>
            Esta mudança não possui dados antes/depois.
          </EmptyDescription>
        </EmptyHeader>
      </Empty>
    )
  }

  return (
    <div className="rounded-lg border">
      <Table>
        <TableHeader>
          <TableRow className="hover:bg-transparent">
            <TableHead className="w-[30%]">Coluna</TableHead>
            <TableHead>Antes</TableHead>
            <TableHead>Depois</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {keys.map((key) => {
            const prev = before ? before[key] : undefined
            const next = after ? after[key] : undefined
            const changed = !sameValue(prev, next)

            return (
              <TableRow
                key={key}
                className={changed ? "bg-amber-500/5" : undefined}
              >
                <TableCell className="font-mono text-xs font-medium">
                  {key}
                  {changed && (
                    <span className="ml-2 rounded-full bg-amber-500/15 px-1.5 py-px text-[10px] font-semibold uppercase tracking-wide text-amber-700 dark:text-amber-400">
                      alterado
                    </span>
                  )}
                </TableCell>
                <TableCell className="font-mono text-xs">
                  {before === null ? (
                    <span className="text-muted-foreground">—</span>
                  ) : prev === null || prev === undefined ? (
                    <span className="text-muted-foreground">NULL</span>
                  ) : (
                    <span
                      className={
                        changed ? "text-rose-700 dark:text-rose-400" : undefined
                      }
                    >
                      {formatValue(prev)}
                    </span>
                  )}
                </TableCell>
                <TableCell className="font-mono text-xs">
                  {after === null ? (
                    <span className="text-muted-foreground">—</span>
                  ) : next === null || next === undefined ? (
                    <span className="text-muted-foreground">NULL</span>
                  ) : (
                    <span
                      className={
                        changed
                          ? "text-emerald-700 dark:text-emerald-400"
                          : undefined
                      }
                    >
                      {formatValue(next)}
                    </span>
                  )}
                </TableCell>
              </TableRow>
            )
          })}
        </TableBody>
      </Table>
    </div>
  )
}
