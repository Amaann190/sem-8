import { ArrowRight, FileText, Receipt, ShoppingCart } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";

type Tile = {
  key: string;
  label: string;
  caption: string;
  value: number | string;
  path: string;
  hover: string;
  captionTone: string;
  iconTone: string;
  icon: React.ReactNode;
};

/** Invoices, quotations and purchase orders, for users who have those modules. */
export function FinanceQuickAccess({
  navigate,
  canInvoices,
  canQuotations,
  canPurchaseOrders,
  invoiceCount,
  quotationCount,
  purchaseOrderCount,
}: {
  navigate: (path: string) => void;
  canInvoices: boolean;
  canQuotations: boolean;
  canPurchaseOrders: boolean;
  invoiceCount?: number;
  quotationCount?: number;
  purchaseOrderCount?: number;
}) {
  const tiles: Tile[] = [];
  if (canInvoices) {
    tiles.push({
      key: "invoices",
      label: "Invoices",
      caption: "Manage Invoices",
      value: invoiceCount ?? "—",
      path: "/invoices",
      hover: "hover:border-emerald-500/50",
      captionTone: "text-emerald-700 dark:text-emerald-400",
      iconTone: "bg-emerald-500/10 text-emerald-700 dark:text-emerald-400",
      icon: <Receipt className="h-5 w-5" />,
    });
  }
  if (canQuotations) {
    tiles.push({
      key: "quotations",
      label: "Quotations",
      caption: "Estimates & Quotes",
      value: quotationCount ?? "—",
      path: "/quotations",
      hover: "hover:border-sky-500/50",
      captionTone: "text-sky-700 dark:text-sky-400",
      iconTone: "bg-sky-500/10 text-sky-700 dark:text-sky-400",
      icon: <FileText className="h-5 w-5" />,
    });
  }
  if (canPurchaseOrders) {
    tiles.push({
      key: "po",
      label: "Purchase Orders",
      caption: "Vendor POs & Tracking",
      value: purchaseOrderCount ?? "—",
      path: "/purchase-orders",
      hover: "hover:border-violet-500/50",
      captionTone: "text-violet-600 dark:text-violet-400",
      iconTone: "bg-violet-500/10 text-violet-600 dark:text-violet-400",
      icon: <ShoppingCart className="h-5 w-5" />,
    });
  }
  if (tiles.length === 0) return null;

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <h2 className="text-sm font-semibold font-heading flex items-center gap-2 text-foreground">
          <Receipt className="h-4 w-4 text-emerald-700 dark:text-emerald-400" /> Finance & Documents
        </h2>
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        {tiles.map((tile) => (
          <Card key={tile.key} className={`bg-card border border-border/60 ${tile.hover} cursor-pointer transition-all shadow-xs`} onClick={() => navigate(tile.path)}>
            <CardContent className="p-4 flex items-center justify-between">
              <div className="space-y-1">
                <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">{tile.label}</p>
                <p className="text-2xl font-bold font-heading text-foreground">{tile.value}</p>
                <p className={`text-xs ${tile.captionTone} font-medium flex items-center gap-1`}>
                  {tile.caption} <ArrowRight className="h-3 w-3" />
                </p>
              </div>
              <div className={`h-10 w-10 rounded-xl flex items-center justify-center ${tile.iconTone}`}>{tile.icon}</div>
            </CardContent>
          </Card>
        ))}
      </div>
    </div>
  );
}
