import * as React from "react"
import { format } from "date-fns"
import { ptBR } from "date-fns/locale"
import { CalendarIcon } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Calendar } from "@/components/ui/calendar"
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover"
import { cn } from "cn"

interface Props {
  id?: string
  value?: string
  onChange: (value: string | undefined) => void
  placeholder?: string
  /** Hora usada ao escolher um dia: "00:00" (início) ou "23:59" (fim). */
  time?: string
  className?: string
}

export function DatePicker({
  id,
  value,
  onChange,
  placeholder = "Selecionar data",
  time = "00:00",
  className,
}: Props) {
  const [open, setOpen] = React.useState(false)

  const selected = React.useMemo(() => {
    if (!value) return undefined
    const parsed = new Date(value)
    return Number.isNaN(parsed.getTime()) ? undefined : parsed
  }, [value])

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          id={id}
          type="button"
          variant="outline"
          size="sm"
          className={cn(
            "w-full justify-start gap-2 font-normal",
            className,
            !selected && "text-muted-foreground"
          )}
        >
          <CalendarIcon className="text-muted-foreground" />
          <span className="truncate">
            {selected ? format(selected, "dd/MM/yyyy") : placeholder}
          </span>
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-auto p-0">
        <Calendar
          mode="single"
          selected={selected}
          defaultMonth={selected}
          locale={ptBR}
          onSelect={(day) => {
            if (!day) {
              onChange(undefined)
              setOpen(false)
              return
            }
            onChange(`${format(day, "yyyy-MM-dd")}T${time}`)
            setOpen(false)
          }}
        />
      </PopoverContent>
    </Popover>
  )
}
