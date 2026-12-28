import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger } from "@/components/ui/select";
import { cn } from "@/lib/utils";
import { STATUS_CONFIG, statusOptions } from "./po-common";

/** Inline status picker. Received states are not offered: they come from logging a receipt. A received order can only be cancelled. */
export function PoStatusSelect({
  status,
  disabled,
  widthClass = "w-32",
  onChange,
}: {
  status?: string | null;
  disabled?: boolean;
  widthClass?: string;
  onChange: (status: string) => void;
}) {
  const current = status ?? "DRAFT";
  const sc = STATUS_CONFIG[current] ?? STATUS_CONFIG.DRAFT;
  const locked = current === "CANCELLED";
  return (
    <Select value={current} disabled={disabled || locked} onValueChange={(v) => { if (v && v !== current) onChange(v); }}>
      <SelectTrigger aria-label="Purchase order status" className={cn("h-7 text-xs border-0 bg-transparent p-0 shadow-none focus:ring-0", widthClass)}>
        <Badge className={cn("text-xs border cursor-pointer", sc.className)}>{sc.label}</Badge>
      </SelectTrigger>
      <SelectContent>
        {statusOptions(current).map((k) => (
          <SelectItem key={k} value={k} disabled={k === current && (k === "RECEIVED" || k === "PARTIALLY_RECEIVED")} className="text-xs">
            {STATUS_CONFIG[k]?.label ?? k}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
