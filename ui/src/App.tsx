import { useCallback, useEffect, useState } from "react"
import { toast } from "sonner"
import { AlertTriangleIcon, Undo2Icon } from "lucide-react"
import { ApiError, api, type ChangeFilters } from "@/api"
import type { Change, Health, TrackedTable, UndoPreview } from "@/types"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import {
  Drawer,
  DrawerContent,
  DrawerDescription,
  DrawerHeader,
  DrawerTitle,
} from "@/components/ui/drawer"
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty"
import {
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
} from "@/components/ui/resizable"
import { SidebarInset, SidebarProvider } from "@/components/ui/sidebar"
import { Toaster } from "@/components/ui/sonner"
import { AppSidebar } from "@/components/app-sidebar"
import { ChangeDetail, ChangeDetailSkeleton } from "@/components/change-detail"
import { ChangeList, ChangeListHeader } from "@/components/change-list"
import { CommandPalette } from "@/components/command-palette"
import { FiltersDialog } from "@/components/filters"
import { SettingsPage } from "@/components/settings-page"
import { SectionCards } from "@/components/section-cards"
import { SiteHeader } from "@/components/site-header"
import { useIsMobile } from "@/hooks/use-mobile"

const DEFAULT_FILTERS: ChangeFilters = { limit: 200 }

interface Detail {
  change: Change
  preview: UndoPreview | null
}

function messageOf(error: unknown): string {
  if (error instanceof ApiError) {
    return error.conflict
      ? `${error.conflict.reason}: ${error.conflict.message}`
      : error.message
  }
  if (error instanceof Error) return error.message
  return String(error)
}

export default function App() {
  const isMobile = useIsMobile()

  const [health, setHealth] = useState<Health | null>(null)
  const [tables, setTables] = useState<TrackedTable[]>([])
  const [loadingTables, setLoadingTables] = useState(true)
  const [filters, setFilters] = useState<ChangeFilters>(DEFAULT_FILTERS)
  const [changes, setChanges] = useState<Change[]>([])
  const [loading, setLoading] = useState(true)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [detail, setDetail] = useState<Detail | null>(null)
  const [detailLoading, setDetailLoading] = useState(false)
  const [busy, setBusy] = useState(false)
  const [undoError, setUndoError] = useState<string | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [commandsOpen, setCommandsOpen] = useState(false)
  const [mobileDetailOpen, setMobileDetailOpen] = useState(false)
  const [filtersOpen, setFiltersOpen] = useState(false)
  const [view, setView] = useState<"history" | "settings">("history")
  const [autoRefresh] = useState(true)

  const loadChanges = useCallback(async () => {
    setLoading(true)
    try {
      setChanges(await api.changes(filters))
      setLoadError(null)
    } catch (e) {
      setLoadError(messageOf(e))
    } finally {
      setLoading(false)
    }
  }, [filters])

  const refreshTables = useCallback(async () => {
    try {
      setTables(await api.tables())
    } catch {
      /* tabela indisponível */
    }
  }, [])

  const loadDetail = useCallback(async (id: string) => {
    setDetailLoading(true)
    try {
      setDetail(await api.change(id))
      setUndoError(null)
    } catch (e) {
      setLoadError(messageOf(e))
    } finally {
      setDetailLoading(false)
    }
  }, [])

  useEffect(() => {
    let cancelled = false
    ;(async () => {
      try {
        const h = await api.health()
        if (!cancelled) setHealth(h)
      } catch (e) {
        if (!cancelled) setLoadError(messageOf(e))
      }
      try {
        const t = await api.tables()
        if (!cancelled) setTables(t)
      } catch {
        /* lista de tabelas é opcional */
      } finally {
        if (!cancelled) setLoadingTables(false)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [])

  useEffect(() => {
    void loadChanges()
  }, [loadChanges])

  useEffect(() => {
    if (!autoRefresh) return
    const id = setInterval(() => {
      void loadChanges()
    }, 30_000)
    return () => clearInterval(id)
  }, [autoRefresh, loadChanges])

  useEffect(() => {
    if (selectedId) void loadDetail(selectedId)
    else setDetail(null)
  }, [selectedId, loadDetail])

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault()
        setCommandsOpen((open) => !open)
      }
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [])

  const selectChange = useCallback(
    (id: string) => {
      setUndoError(null)
      setSelectedId(id)
      if (isMobile) setMobileDetailOpen(true)
    },
    [isMobile]
  )

  const runUndo = useCallback(
    async (id: string, strategy: "abort" | "force") => {
      setBusy(true)
      setUndoError(null)
      try {
        const result = await api.undo(id, strategy)
        toast.success("Mudança restaurada", {
          description: `Ação aplicada: ${result.compensatingAction}.`,
        })
        await loadDetail(id)
        await loadChanges()
      } catch (e) {
        const message = messageOf(e)
        setUndoError(message)
        toast.error("Falha na restauração", { description: message })
        await loadDetail(id)
      } finally {
        setBusy(false)
      }
    },
    [loadDetail, loadChanges]
  )

  const handleUndoFromList = useCallback(
    (id: string) => {
      selectChange(id)
    },
    [selectChange]
  )

  const connected = health?.connected ?? false
  const detailNode =
    detailLoading && !detail ? (
      <ChangeDetailSkeleton />
    ) : detail ? (
      <ChangeDetail
        key={detail.change.id}
        change={detail.change}
        preview={detail.preview}
        busy={busy}
        error={undoError}
        onUndo={(strategy) => void runUndo(detail.change.id, strategy)}
        onDismissError={() => setUndoError(null)}
      />
    ) : (
      <div className="flex h-full items-center justify-center p-6">
        <Empty>
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <Undo2Icon />
            </EmptyMedia>
            <EmptyTitle>Selecione uma mudança</EmptyTitle>
            <EmptyDescription>
              Clique em um item da lista para ver os dados antes/depois e
              restaurar.
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      </div>
    )

  return (
    <>
      <SidebarProvider
        className="h-svh overflow-hidden"
        style={
          {
            "--sidebar-width": "calc(var(--spacing) * 72)",
            "--header-height": "calc(var(--spacing) * 12)",
          } as React.CSSProperties
        }
      >
        <AppSidebar
          tables={tables}
          activeTable={filters.table}
          health={health}
          loadingTables={loadingTables}
          onSelectTable={(table) => setFilters({ ...filters, table })}
          onRefresh={() => void loadChanges()}
          onOpenCommands={() => setCommandsOpen(true)}
          activeView={view}
          onSelectView={setView}
        />

        <SidebarInset className="overflow-hidden">
          <SiteHeader
            activeTable={filters.table}
            tables={tables}
            loading={loading}
            onOpenCommands={() => setCommandsOpen(true)}
            onRefresh={() => void loadChanges()}
            onSelectTable={(table) => setFilters({ ...filters, table })}
            onOpenFilters={() => setFiltersOpen(true)}
            view={view}
          />

          <main className="flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto p-4 md:p-6">
            {loadError && (
              <Alert variant="destructive">
                <AlertTriangleIcon />
                <AlertTitle>Não foi possível carregar</AlertTitle>
                <AlertDescription>{loadError}</AlertDescription>
              </Alert>
            )}

            {view === "settings" ? (
              <SettingsPage
                health={health}
                tables={tables}
                onRefresh={() => {
                  void loadChanges()
                  void refreshTables()
                }}
              />
            ) : (
              <>
                <SectionCards
                  changes={changes}
                  tables={tables.length}
                  health={health}
                />

                <FiltersDialog
                  filters={filters}
                  tables={tables}
                  onChange={setFilters}
                  onRefresh={() => void loadChanges()}
                  onReset={() => setFilters(DEFAULT_FILTERS)}
                  open={filtersOpen}
                  onOpenChange={setFiltersOpen}
                />

                {isMobile ? (
                  <div className="flex h-[60vh] min-h-[400px] shrink-0 flex-col overflow-hidden rounded-xl border">
                    <ChangeListHeader count={changes.length} />
                    <div className="min-h-0 flex-1">
                      <ChangeList
                        changes={changes}
                        selectedId={selectedId}
                        loading={loading}
                        onSelect={selectChange}
                        onUndo={handleUndoFromList}
                      />
                    </div>
                  </div>
                ) : (
                  <ResizablePanelGroup
                    orientation="horizontal"
                    className="h-[60vh] min-h-[440px] shrink-0"
                  >
                    <ResizablePanel defaultSize="42" minSize="25">
                      <div className="flex h-full flex-col overflow-hidden rounded-xl border">
                        <ChangeListHeader count={changes.length} />
                        <div className="min-h-0 flex-1">
                          <ChangeList
                            changes={changes}
                            selectedId={selectedId}
                            loading={loading}
                            onSelect={selectChange}
                            onUndo={handleUndoFromList}
                          />
                        </div>
                      </div>
                    </ResizablePanel>

                    <ResizableHandle
                      withHandle
                      className="mx-2 w-px bg-border"
                    />

                    <ResizablePanel defaultSize="58" minSize="30">
                      <div className="h-full overflow-hidden rounded-xl border">
                        {detailNode}
                      </div>
                    </ResizablePanel>
                  </ResizablePanelGroup>
                )}
              </>
            )}
          </main>
        </SidebarInset>

        <Drawer open={mobileDetailOpen} onOpenChange={setMobileDetailOpen}>
          <DrawerContent className="max-h-[92vh]">
            <DrawerHeader>
              <DrawerTitle>Detalhe da mudança</DrawerTitle>
              <DrawerDescription>
                Estado antes, depois e restauração.
              </DrawerDescription>
            </DrawerHeader>
            <div className="min-h-[60vh] overflow-y-auto px-1 pb-6">
              {detailNode}
            </div>
          </DrawerContent>
        </Drawer>
      </SidebarProvider>

      <CommandPalette
        open={commandsOpen}
        onOpenChange={setCommandsOpen}
        tables={tables}
        changes={changes}
        filters={filters}
        onSelectTable={(table) => setFilters({ ...filters, table })}
        onSetFilters={setFilters}
        onRefresh={() => void loadChanges()}
        onSelectChange={selectChange}
      />

      <Toaster position="top-center" richColors />
      {!connected && health && (
        <div className="pointer-events-none fixed right-4 bottom-4 z-40">
          <Alert
            variant="destructive"
            className="pointer-events-auto shadow-lg"
          >
            <AlertTriangleIcon />
            <AlertTitle>Banco desconectado</AlertTitle>
            <AlertDescription>
              Verifique as variáveis DB_* e reinicie o servidor.
            </AlertDescription>
          </Alert>
        </div>
      )}
    </>
  )
}
