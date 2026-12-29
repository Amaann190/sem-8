import { useQuery } from "@tanstack/react-query";
import { CalendarClock, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableFooter, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { apiJson, errorMessage } from "@/lib/api-fetch";
import { formatINR, pluralize } from "@/lib/money";
import { cn, formatDateOnly } from "@/lib/utils";

interface AgeingAmounts {
  invoiceCount: number;
  notDue: number;
  days1to30: number;
  days31to60: number;
  days61to90: number;
  over90: number;
  overdue: number;
  outstanding: number;
}

interface Ageing {
  asOf: string;
  clients: Array<AgeingAmounts & { clientId: string | null; clientName: string | null }>;
  totals: AgeingAmounts;
  otherCurrencies: string[];
  unreadableDueDates?: { invoiceCount: number; amount: number };
}

const COLUMNS: Array<{ key: keyof AgeingAmounts; label: string; className?: string }> = [
  { key: "notDue", label: "Not yet due" },
  { key: "days1to30", label: "1-30 days" },
  { key: "days31to60", label: "31-60 days" },
  { key: "days61to90", label: "61-90 days" },
  { key: "over90", label: "Over 90 days", className: "text-destructive" },
  { key: "overdue", label: "Total overdue", className: "font-semibold" },
  { key: "outstanding", label: "Outstanding", className: "font-semibold" },
];

const amount = (n: number) => (n ? formatINR(n) : "-");

export interface AgeingPanelProps {
  selectedClient: { id: string; name: string } | null;
  /** Shows only this client's invoices in the list below; null shows every client again. */
  onSelectClient: (client: { id: string; name: string } | null) => void;
}

/** Who owes how much for how long, from GET /api/invoices/ageing. */
export function AgeingPanel({ selectedClient, onSelectClient }: AgeingPanelProps) {
  // The key starts with the invoices path, so refreshing the invoice list refreshes this too.
  const { data, isLoading, error } = useQuery<Ageing>({
    queryKey: ["/api/invoices", "ageing"],
    queryFn: () => apiJson<Ageing>("/api/invoices/ageing"),
  });

  return (
    <Card>
      <CardContent className="p-5 space-y-3">
        <div className="flex items-center justify-between gap-3 flex-wrap">
          <div>
            <h2 className="font-semibold text-sm flex items-center gap-2">
              <CalendarClock className="h-4 w-4 text-primary" /> Ageing
            </h2>
            <p className="text-xs text-muted-foreground mt-0.5">
              Unpaid balances by days past the due date{data ? `, as of ${formatDateOnly(data.asOf)}` : ""}. Select a client to see only their invoices below.
            </p>
          </div>
          {selectedClient && (
            <Button size="sm" variant="outline" className="h-7 text-xs gap-1" onClick={() => onSelectClient(null)}>
              <X className="h-3 w-3" /> Showing {selectedClient.name}: show all clients
            </Button>
          )}
        </div>

        {isLoading ? (
          <Skeleton className="h-32 rounded-lg" />
        ) : error ? (
          <p className="text-sm text-destructive">{errorMessage(error, "Could not load the ageing view")}</p>
        ) : !data || data.clients.length === 0 ? (
          <p className="text-sm text-muted-foreground text-center py-6">No unpaid invoices. Every issued invoice has been paid.</p>
        ) : (
          <>
            <div className="max-h-96 overflow-auto">
              <Table className="text-xs">
                <TableHeader>
                  <TableRow>
                    <TableHead>Client</TableHead>
                    {COLUMNS.map((c) => <TableHead key={c.key} className="text-right">{c.label}</TableHead>)}
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {data.clients.map((row) => {
                    const { clientId } = row;
                    const name = row.clientName ?? "No client";
                    return (
                      <TableRow key={clientId ?? "none"} className={cn(clientId !== null && clientId === selectedClient?.id && "bg-muted/60")}>
                        <TableCell className="font-medium">
                          {clientId ? (
                            <button type="button" className="text-left hover:underline" aria-pressed={clientId === selectedClient?.id}
                              onClick={() => onSelectClient(clientId === selectedClient?.id ? null : { id: clientId, name })}>
                              {name}
                            </button>
                          ) : name}
                          <span className="block text-muted-foreground font-normal">{pluralize(row.invoiceCount, "unpaid invoice")}</span>
                        </TableCell>
                        {COLUMNS.map((c) => (
                          <TableCell key={c.key} className={cn("text-right font-mono", row[c.key] > 0 && c.className)}>{amount(row[c.key])}</TableCell>
                        ))}
                      </TableRow>
                    );
                  })}
                </TableBody>
                <TableFooter>
                  <TableRow className="font-bold">
                    <TableCell>Total</TableCell>
                    {COLUMNS.map((c) => <TableCell key={c.key} className="text-right font-mono">{formatINR(data.totals[c.key])}</TableCell>)}
                  </TableRow>
                </TableFooter>
              </Table>
            </div>
            {data.unreadableDueDates && data.unreadableDueDates.invoiceCount > 0 && (
              <p className="text-xs text-amber-700 dark:text-amber-400">
                {pluralize(data.unreadableDueDates.invoiceCount, "invoice")} ({formatINR(data.unreadableDueDates.amount)}){" "}
                {data.unreadableDueDates.invoiceCount === 1
                  ? "has a due date that cannot be read and is"
                  : "have a due date that cannot be read and are"} counted as not yet due. Open the invoice and enter the due date again.
              </p>
            )}
            {data.otherCurrencies.length > 0 && (
              <p className="text-xs text-muted-foreground">
                Includes invoices in {data.otherCurrencies.join(", ")}, added at face value without conversion to rupees, as in the totals above.
              </p>
            )}
          </>
        )}
      </CardContent>
    </Card>
  );
}
