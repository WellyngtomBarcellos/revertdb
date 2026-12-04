import {
  ChevronRightIcon,
  MenuIcon,
  MoonIcon,
  RefreshCwIcon,
  SearchIcon,
  SlidersHorizontalIcon,
  SunIcon,
} from "lucide-react"
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from "@/components/ui/breadcrumb"
import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Separator } from "@/components/ui/separator"
import { SidebarTrigger } from "@/components/ui/sidebar"
import { Spinner } from "@/components/ui/spinner"
import { useTheme } from "@/components/theme-provider"
import type { TrackedTable } from "@/types"

interface Props {
  activeTable: string | undefined
  tables: TrackedTable[]
  loading: boolean
  onOpenCommands: () => void
  onRefresh: () => void
  onSelectTable: (table: string | undefined) => void
  onOpenFilters: () => void
  view?: string
}

export function SiteHeader({
  activeTable,
  tables,
  loading,
  onOpenCommands,
  onRefresh,
  onSelectTable,
  onOpenFilters,
  view,
}: Props) {
  const { theme, setTheme } = useTheme()

  return (
    <header className="flex h-12 shrink-0 items-center gap-2 border-b px-4">
      <div className="flex items-center gap-2">
        <SidebarTrigger className="hidden md:inline-flex" />

        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              variant="ghost"
              size="icon-sm"
              className="md:hidden"
              aria-label="Abrir menu"
            >
              <MenuIcon />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="w-64">
            <DropdownMenuLabel className="text-xs text-muted-foreground">
              Navegação
            </DropdownMenuLabel>
            <DropdownMenuItem
              onClick={() => onSelectTable(undefined)}
              data-active={activeTable === undefined}
            >
              <ChevronRightIcon className="opacity-0" />
              Histórico
            </DropdownMenuItem>
            <DropdownMenuItem onClick={onOpenCommands}>
              <SearchIcon />
              Comandos
            </DropdownMenuItem>
            {tables.length > 0 && <DropdownMenuSeparator />}
            {tables.slice(0, 8).map((t) => {
              const full = `${t.schema}.${t.table}`
              return (
                <DropdownMenuItem
                  key={full}
                  onClick={() => onSelectTable(full)}
                >
                  <ChevronRightIcon
                    className={full === activeTable ? "" : "opacity-0"}
                  />
                  <span className="truncate">{full}</span>
                </DropdownMenuItem>
              )
            })}
          </DropdownMenuContent>
        </DropdownMenu>

        <Separator
          orientation="vertical"
          className="mr-1 hidden h-4 md:!block"
        />

        <Breadcrumb>
          <BreadcrumbList>
            <BreadcrumbItem>
              <BreadcrumbLink href="#">RevertDB</BreadcrumbLink>
            </BreadcrumbItem>
            <BreadcrumbSeparator>
              <ChevronRightIcon className="size-3" />
            </BreadcrumbSeparator>
            <BreadcrumbItem>
              {activeTable ? (
                <>
                  <BreadcrumbLink
                    href="#"
                    onClick={() => onSelectTable(undefined)}
                  >
                    Histórico
                  </BreadcrumbLink>
                  <BreadcrumbSeparator>
                    <ChevronRightIcon className="size-3" />
                  </BreadcrumbSeparator>
                  <BreadcrumbPage className="font-medium">
                    {activeTable}
                  </BreadcrumbPage>
                </>
              ) : (
                <BreadcrumbPage>
                  {view === "settings" ? "Configurações" : "Histórico"}
                </BreadcrumbPage>
              )}
            </BreadcrumbItem>
          </BreadcrumbList>
        </Breadcrumb>
      </div>

      <div className="ml-auto flex items-center gap-1">
        <Button
          variant="outline"
          size="sm"
          className="hidden h-8 gap-2 text-muted-foreground sm:inline-flex"
          onClick={onOpenCommands}
        >
          <SearchIcon />
          Buscar
          <kbd className="pointer-events-none ml-1 inline-flex h-5 select-none items-center gap-1 rounded border bg-muted px-1.5 font-mono text-[10px] font-medium text-muted-foreground">
            ⌘K
          </kbd>
        </Button>

        <Button
          variant="outline"
          size="sm"
          className="gap-2 text-muted-foreground"
          onClick={onOpenFilters}
        >
          <SlidersHorizontalIcon />
          Filtros
        </Button>

        <Button
          variant="ghost"
          size="icon-sm"
          className="sm:hidden"
          onClick={onOpenCommands}
          aria-label="Buscar"
        >
          <SearchIcon />
        </Button>

        <Button
          variant="ghost"
          size="icon-sm"
          onClick={onRefresh}
          aria-label="Atualizar"
          disabled={loading}
        >
          {loading ? <Spinner className="size-4" /> : <RefreshCwIcon />}
        </Button>

        <Button
          variant="ghost"
          size="icon-sm"
          onClick={() => setTheme(theme === "dark" ? "light" : "dark")}
          aria-label="Alternar tema"
        >
          {theme === "dark" ? <SunIcon /> : <MoonIcon />}
        </Button>
      </div>
    </header>
  )
}
