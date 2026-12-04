import { ActivityIcon, HistoryIcon, Table2Icon, Undo2Icon } from "lucide-react"
import { Badge } from "@/components/ui/badge"
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
} from "@/components/ui/card"
import type { Change, Health } from "@/types"
import { relativeTime } from "@/lib/format"

interface Props {
  changes: Change[]
  tables: number
  health: Health | null
}

export function SectionCards({ changes, tables, health }: Props) {
  const active = changes.filter((c) => c.revertedAt === null).length
  const reverted = changes.length - active
  const latest = changes.length > 0 ? changes[0]?.timestamp : null

  const cards = [
    {
      title: "Mudanças",
      value: String(changes.length),
      description: "resultados no filtro atual",
      icon: HistoryIcon,
      badge: health?.tracked != null ? `${health.tracked} no banco` : undefined,
    },
    {
      title: "Não revertidas",
      value: String(active),
      description: "aguardando restauração",
      icon: Undo2Icon,
      badge: reverted > 0 ? `${reverted} revertida(s)` : undefined,
    },
    {
      title: "Tabelas monitoradas",
      value: String(tables),
      description: "com captura ativa",
      icon: Table2Icon,
      badge: health?.database ?? undefined,
    },
    {
      title: "Última atividade",
      value: latest ? relativeTime(latest) : "—",
      description: "mudança mais recente",
      icon: ActivityIcon,
      badge: undefined,
    },
  ]

  return (
    <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
      {cards.map((card) => (
        <Card key={card.title}>
          <CardHeader>
            <CardDescription className="flex items-center gap-2">
              <card.icon className="size-3.5 text-muted-foreground" />
              {card.title}
            </CardDescription>
            <CardAction>
              {card.badge && (
                <Badge
                  variant="outline"
                  className="font-normal text-muted-foreground"
                >
                  {card.badge}
                </Badge>
              )}
            </CardAction>
          </CardHeader>
          <CardContent>
            <div className="text-3xl font-semibold tabular-nums tracking-tight">
              {card.value}
            </div>
          </CardContent>
          <CardFooter>
            <p className="text-xs text-muted-foreground">{card.description}</p>
          </CardFooter>
        </Card>
      ))}
    </div>
  )
}
