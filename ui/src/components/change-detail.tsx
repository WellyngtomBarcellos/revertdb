import {
  AlertTriangleIcon,
  CheckIcon,
  CopyIcon,
  InfoIcon,
  Undo2Icon,
  XIcon,
} from "lucide-react"
import type { Change, ConflictReason, UndoPreview } from "@/types"
import {
  Alert,
  AlertAction,
  AlertDescription,
  AlertTitle,
} from "@/components/ui/alert"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { ScrollArea } from "@/components/ui/scroll-area"
import { Separator } from "@/components/ui/separator"
import { Skeleton } from "@/components/ui/skeleton"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip"
import { DiffView } from "@/components/diff-view"
import { formatKey, formatTime } from "@/lib/format"

const REASON_LABELS: Record<ConflictReason, string> = {
  ALREADY_REVERTED: "Esta mudança já foi revertida.",
  TABLE_MISSING: "A tabela não existe mais no banco.",
  UNTRACKED_TABLE: "A tabela não está mais monitorada pelo RevertDB.",
  ROW_MISSING: "O registro não existe mais — nada para restaurar.",
  ROW_EXISTS: "O registro já existe — o DELETE não pode ser desfeito.",
  STATE_DIVERGED: "O registro mudou depois da captura desta mudança.",
}

const FORCEABLE_REASONS: ConflictReason[] = [
  "ROW_MISSING",
  "ROW_EXISTS",
  "STATE_DIVERGED",
]

const ACTION_LABELS: Record<string, string> = {
  INSERT: "INSERT (inserir a linha de volta)",
  UPDATE: "UPDATE (restaurar os valores anteriores)",
  DELETE: "DELETE (remover a linha)",
}

const META: Array<{ key: string; label: string; get: (c: Change) => string }> =
  [
    { key: "id", label: "ID", get: (c) => c.id },
    { key: "ts", label: "Capturado em", get: (c) => formatTime(c.timestamp) },
    { key: "rev", label: "Revertido em", get: (c) => formatTime(c.revertedAt) },
    { key: "user", label: "Usuário", get: (c) => c.userId ?? "—" },
    {
      key: "conn",
      label: "Conexão",
      get: (c) => String(c.connectionId ?? "—"),
    },
    { key: "cs", label: "ChangeSet", get: (c) => c.changesetId ?? "—" },
  ]

interface Props {
  change: Change
  preview: UndoPreview | null
  busy: boolean
  error: string | null
  onUndo: (strategy: "abort" | "force") => void
  onDismissError: () => void
}

export function ChangeDetail({
  change,
  preview,
  busy,
  error,
  onUndo,
  onDismissError,
}: Props) {
  const canUndo = preview?.canUndo ?? false
  const conflict = preview?.conflict ?? null
  const forceable =
    conflict !== null && FORCEABLE_REASONS.includes(conflict.reason)

  const confirmLabel =
    forceable && !canUndo ? "Forçar restauração" : "Desfazer esta mudança"

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex h-11 shrink-0 items-center gap-2 border-b px-4">
        <Badge
          variant="outline"
          className={`font-mono ${
            change.operation === "INSERT"
              ? "border-transparent! bg-emerald-500/12 text-emerald-700! dark:text-emerald-400!"
              : change.operation === "UPDATE"
                ? "border-transparent! bg-sky-500/12 text-sky-700! dark:text-sky-400!"
                : "border-transparent! bg-rose-500/12 text-rose-700! dark:text-rose-400!"
          }`}
        >
          {change.operation}
        </Badge>
        <span className="truncate text-sm font-medium">
          {change.schema}.{change.table}
        </span>
        <span className="ml-auto truncate font-mono text-xs text-muted-foreground">
          pk: {formatKey(change.primaryKey)}
        </span>
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant="ghost"
              size="icon-xs"
              aria-label="Copiar ID"
              onClick={() => void navigator.clipboard.writeText(change.id)}
            >
              <CopyIcon />
            </Button>
          </TooltipTrigger>
          <TooltipContent>Copiar ID</TooltipContent>
        </Tooltip>
      </div>

      <ScrollArea className="min-h-0 flex-1">
        <div className="flex flex-col gap-5 p-4">
          {error && (
            <Alert variant="destructive">
              <AlertTriangleIcon />
              <AlertTitle>Falha na restauração</AlertTitle>
              <AlertDescription>{error}</AlertDescription>
              <AlertAction>
                <Button
                  variant="ghost"
                  size="icon-xs"
                  onClick={onDismissError}
                  aria-label="Fechar"
                >
                  <XIcon />
                </Button>
              </AlertAction>
            </Alert>
          )}

          {preview && conflict && (
            <Alert variant="destructive">
              <AlertTriangleIcon />
              <AlertTitle>Conflito: {conflict.reason}</AlertTitle>
              <AlertDescription>
                {REASON_LABELS[conflict.reason] ?? conflict.message}
                {conflict.changedColumns.length > 0 && (
                  <>
                    <br />
                    Colunas alteradas: {conflict.changedColumns.join(", ")}
                  </>
                )}
              </AlertDescription>
            </Alert>
          )}

          {preview && canUndo && (
            <Alert>
              <CheckIcon />
              <AlertTitle>Pronto para desfazer</AlertTitle>
              <AlertDescription>
                Ação compensatória:{" "}
                <strong>{ACTION_LABELS[preview.compensatingAction]}</strong>
              </AlertDescription>
            </Alert>
          )}

          {!preview && !error && (
            <Alert>
              <InfoIcon />
              <AlertDescription>
                Calculando estado atual do registro…
              </AlertDescription>
            </Alert>
          )}

          <div>
            <h3 className="mb-2 text-xs font-medium uppercase tracking-wide text-muted-foreground">
              Metadados
            </h3>
            <dl className="grid grid-cols-2 gap-x-6 gap-y-3 rounded-lg border p-3 sm:grid-cols-3">
              {META.map((item) => (
                <div key={item.key} className="min-w-0">
                  <dt className="text-xs text-muted-foreground">
                    {item.label}
                  </dt>
                  <dd className="truncate font-mono text-xs">
                    {item.get(change)}
                  </dd>
                </div>
              ))}
            </dl>
          </div>

          <div>
            <h3 className="mb-2 text-xs font-medium uppercase tracking-wide text-muted-foreground">
              Dados alterados
            </h3>
            <Tabs defaultValue="diff">
              <TabsList className="mb-3">
                <TabsTrigger value="diff">Antes / Depois</TabsTrigger>
                <TabsTrigger value="json">JSON</TabsTrigger>
              </TabsList>
              <TabsContent value="diff">
                <DiffView change={change} />
              </TabsContent>
              <TabsContent value="json">
                <pre className="max-h-80 overflow-auto rounded-lg border bg-muted/40 p-3 font-mono text-xs leading-relaxed">
                  {JSON.stringify(
                    { before: change.previousState, after: change.newState },
                    null,
                    2
                  )}
                </pre>
              </TabsContent>
            </Tabs>
          </div>

          <Separator />
        </div>
      </ScrollArea>

      <div className="shrink-0 border-t p-4">
        <div className="flex flex-wrap items-center gap-2">
          {(canUndo || forceable) && (
            <AlertDialog>
              <AlertDialogTrigger asChild>
                <Button
                  variant={forceable && !canUndo ? "destructive" : "default"}
                  disabled={busy}
                >
                  {busy ? (
                    <>
                      <Undo2Icon className="animate-spin" />
                      Restaurando…
                    </>
                  ) : (
                    <>
                      <Undo2Icon />
                      {confirmLabel}
                    </>
                  )}
                </Button>
              </AlertDialogTrigger>
              <AlertDialogContent>
                <AlertDialogHeader>
                  <AlertDialogTitle>
                    {forceable && !canUndo
                      ? "Forçar restauração?"
                      : "Desfazer esta mudança?"}
                  </AlertDialogTitle>
                  <AlertDialogDescription>
                    {forceable && !canUndo
                      ? "O estado atual diverge do esperado. A restauração será aplicada mesmo assim e pode sobrescrever alterações feitas depois da captura."
                      : `Uma única transação aplicará ${ACTION_LABELS[preview?.compensatingAction ?? "UPDATE"]}. Esta ação não pode ser desfeita automaticamente.`}
                  </AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter>
                  <AlertDialogCancel>Cancelar</AlertDialogCancel>
                  <AlertDialogAction
                    className={
                      forceable && !canUndo
                        ? "bg-destructive text-white hover:bg-destructive/90"
                        : undefined
                    }
                    onClick={() =>
                      onUndo(forceable && !canUndo ? "force" : "abort")
                    }
                  >
                    {forceable && !canUndo ? "Sim, forçar" : "Sim, restaurar"}
                  </AlertDialogAction>
                </AlertDialogFooter>
              </AlertDialogContent>
            </AlertDialog>
          )}

          <p className="text-xs text-muted-foreground">
            {busy
              ? "Aplicando a transação…"
              : canUndo || forceable
                ? "A restauração roda em uma única transação."
                : "Nenhuma ação disponível para este estado."}
          </p>
        </div>
      </div>
    </div>
  )
}

export function ChangeDetailSkeleton() {
  return (
    <div className="flex flex-col gap-4 p-4">
      <Skeleton className="h-5 w-40" />
      <Skeleton className="h-24 w-full" />
      <Skeleton className="h-48 w-full" />
    </div>
  )
}

export { FORCEABLE_REASONS }
