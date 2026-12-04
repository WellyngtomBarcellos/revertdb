import {
  BookOpenIcon,
  CommandIcon,
  DatabaseIcon,
  GitBranchIcon,
  HistoryIcon,
  RefreshCwIcon,
  Settings2Icon,
  Table2Icon,
} from "lucide-react"
import { Avatar, AvatarFallback } from "@/components/ui/avatar"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuBadge,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSkeleton,
  SidebarRail,
  SidebarSeparator,
} from "@/components/ui/sidebar"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip"
import type { Health, TrackedTable } from "@/types"
import { useTheme } from "@/components/theme-provider"

const DOCS_URL = "https://github.com/WellyngtomBarcellos/RevertDB-docs"
const REPO_URL = "https://github.com/WellyngtomBarcellos/revertdb"

interface Props {
  tables: TrackedTable[]
  activeTable: string | undefined
  health: Health | null
  loadingTables: boolean
  onSelectTable: (table: string | undefined) => void
  onRefresh: () => void
  onOpenCommands: () => void
  activeView: string
  onSelectView: (view: "history" | "settings") => void
}

export function AppSidebar({
  tables,
  activeTable,
  health,
  loadingTables,
  onSelectTable,
  onRefresh,
  onOpenCommands,
  activeView,
  onSelectView,
}: Props) {
  const { theme, setTheme } = useTheme()
  const connected = health?.connected ?? false

  return (
    <Sidebar collapsible="offcanvas" variant="inset">
      <SidebarHeader>
        <SidebarMenu>
          <SidebarMenuItem>
            <SidebarMenuButton
              size="lg"
              tooltip="RevertDB"
              onClick={() => onSelectTable(undefined)}
            >
              <div className="flex aspect-square size-8 items-center justify-center rounded-lg bg-primary text-primary-foreground">
                <DatabaseIcon className="size-4" />
              </div>
              <div className="grid flex-1 text-left text-sm leading-tight">
                <span className="truncate font-semibold">RDB</span>
                <span className="truncate text-xs text-muted-foreground">
                  {health?.database ?? "sem conexão"}
                </span>
              </div>
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarHeader>

      <SidebarContent>
        <SidebarGroup>
          <SidebarGroupLabel>Principal</SidebarGroupLabel>
          <SidebarMenu>
            <SidebarMenuItem>
              <SidebarMenuButton
                isActive={activeTable === undefined}
                tooltip="Histórico completo"
                onClick={() => {
                  onSelectView("history")
                  onSelectTable(undefined)
                }}
              >
                <HistoryIcon />
                <span>Histórico</span>
              </SidebarMenuButton>
            </SidebarMenuItem>
            <SidebarMenuItem>
              <SidebarMenuButton
                tooltip="Abrir paleta de comandos"
                onClick={() => {
                  onSelectView("history")
                  onOpenCommands()
                }}
              >
                <CommandIcon />
                <span>Comandos</span>
              </SidebarMenuButton>
              <SidebarMenuBadge className="hidden gap-1 sm:flex">
                <kbd className="pointer-events-none inline-flex h-5 select-none items-center gap-1 rounded border bg-muted px-1.5 font-mono text-[10px] font-medium text-muted-foreground">
                  <span className="text-xs">⌘</span>K
                </kbd>
              </SidebarMenuBadge>
            </SidebarMenuItem>
            <SidebarMenuItem>
              <SidebarMenuButton
                isActive={activeView === "settings"}
                tooltip="Configurações"
                onClick={() => onSelectView("settings")}
              >
                <Settings2Icon />
                <span>Configurações</span>
              </SidebarMenuButton>
            </SidebarMenuItem>
          </SidebarMenu>
        </SidebarGroup>

        <SidebarGroup>
          <SidebarGroupLabel>Tabelas monitoradas</SidebarGroupLabel>
          <SidebarMenu>
            {loadingTables && tables.length === 0 && (
              <>
                <SidebarMenuSkeleton showIcon />
                <SidebarMenuSkeleton showIcon />
                <SidebarMenuSkeleton showIcon />
              </>
            )}
            {!loadingTables && tables.length === 0 && (
              <p className="px-2 py-1.5 text-xs text-sidebar-foreground/60">
                Nenhuma tabela monitorada.
              </p>
            )}
            {tables.map((t) => {
              const full = `${t.schema}.${t.table}`
              return (
                <SidebarMenuItem key={full}>
                  <SidebarMenuButton
                    isActive={activeTable === full}
                    tooltip={full}
                    onClick={() => {
                      onSelectView("history")
                      onSelectTable(full)
                    }}
                  >
                    <Table2Icon />
                    <span className="truncate">{full}</span>
                  </SidebarMenuButton>
                </SidebarMenuItem>
              )
            })}
          </SidebarMenu>
        </SidebarGroup>

        <SidebarGroup className="mt-auto">
          <SidebarGroupLabel>Ajuda</SidebarGroupLabel>
          <SidebarMenu>
            <SidebarMenuItem>
              <SidebarMenuButton asChild tooltip="Documentação">
                <a href={DOCS_URL} target="_blank" rel="noreferrer">
                  <BookOpenIcon />
                  <span>Documentação</span>
                </a>
              </SidebarMenuButton>
            </SidebarMenuItem>
            <SidebarMenuItem>
              <SidebarMenuButton asChild tooltip="Repositório">
                <a href={REPO_URL} target="_blank" rel="noreferrer">
                  <GitBranchIcon />
                  <span>Repositório</span>
                </a>
              </SidebarMenuButton>
            </SidebarMenuItem>
          </SidebarMenu>
        </SidebarGroup>
      </SidebarContent>

      <SidebarSeparator />

      <SidebarFooter>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              variant="ghost"
              className="h-9 w-full justify-start gap-2 px-2"
            >
              <Avatar className="size-7">
                <AvatarFallback className="bg-primary text-xs text-primary-foreground">
                  {connected ? "DB" : "—"}
                </AvatarFallback>
              </Avatar>
              <span className="grid flex-1 text-left text-xs leading-tight">
                <span className="truncate font-medium">
                  {health?.database ?? "desconectado"}
                </span>
                <span className="truncate text-muted-foreground">
                  {connected
                    ? `${health?.tracked ?? 0} mudança(s)`
                    : "sem conexão"}
                </span>
              </span>
              <Tooltip>
                <TooltipTrigger asChild>
                  <span
                    className={`size-2 shrink-0 rounded-full ${connected ? "bg-emerald-500" : "bg-destructive"}`}
                    aria-hidden
                  />
                </TooltipTrigger>
                <TooltipContent side="right">
                  {connected ? "Conectado" : "Desconectado"}
                </TooltipContent>
              </Tooltip>
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent side="top" align="start" className="w-56">
            <DropdownMenuLabel className="text-xs text-muted-foreground">
              Conexão
            </DropdownMenuLabel>
            <DropdownMenuItem onClick={onRefresh}>
              <RefreshCwIcon />
              Atualizar histórico
            </DropdownMenuItem>
            <DropdownMenuItem onClick={onOpenCommands}>
              <CommandIcon />
              Paleta de comandos
              <Badge
                variant="outline"
                className="ml-auto font-mono text-[10px]"
              >
                ⌘K
              </Badge>
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              onClick={() => setTheme(theme === "dark" ? "light" : "dark")}
            >
              <Settings2Icon />
              Alternar tema
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </SidebarFooter>

      <SidebarRail />
    </Sidebar>
  )
}
