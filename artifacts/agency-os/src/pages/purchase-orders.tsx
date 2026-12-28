import { useState } from "react";
import { useAuth } from "@/App";
import { can } from "@/lib/finance-access";
import {
  useCreatePurchaseOrder, useUpdatePurchaseOrder, useDeletePurchaseOrder,
  useListClients, getListPurchaseOrdersQueryKey,
} from "@workspace/api-client-react";
import type { PurchaseOrder } from "@workspace/api-client-react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { openPrintWindow, buildPurchaseOrderHtml, type PurchaseOrderPdfData } from "@/lib/pdf-print";
import { EMPTY_COMPANY, ensureCompanySettings, useCompanySettings } from "@/hooks/use-company-settings";
import { apiJson, errorMessage } from "@/lib/api-fetch";
import { useConfirm } from "@/components/common/confirm-dialog";
import { PoListView } from "@/components/purchase-orders/po-list-view";
import { PoDetailView } from "@/components/purchase-orders/po-detail-view";
import { PoFormView } from "@/components/purchase-orders/po-form-view";
import { PoReceiptDialog, type ReceiptValues } from "@/components/purchase-orders/po-receipt-dialog";
import type { LineItem, PoVendor } from "@/components/purchase-orders/po-common";
import { usePagedList } from "@/hooks/use-paged-list";

export default function PurchaseOrdersPage() {
  const { user } = useAuth();
  const qc = useQueryClient();
  const confirmAction = useConfirm();
  // "Issue Purchase Order" on a vendor card arrives as ?vendorId=: open a new order for that vendor.
  const [initialVendorId, setInitialVendorId] = useState(() => new URLSearchParams(window.location.search).get("vendorId") ?? "");
  const [view, setView] = useState<"list" | "form" | "detail">(initialVendorId ? "form" : "list");
  const [selectedState, setSelected] = useState<PurchaseOrder | null>(null);
  const [editMode, setEditMode] = useState(false);
  const [statusFilter, setStatusFilter] = useState("ALL");
  const [downloadingId, setDownloadingId] = useState<string | null>(null);
  const [receiptTargetPo, setReceiptTargetPo] = useState<PurchaseOrder | null>(null);

  // The KPI cards and the status filter are computed in the browser, so every order is loaded (200 per request); the
  // table shows them 50 at a time.
  const { items: orders, isLoading, isError } = usePagedList<PurchaseOrder>("/api/purchase-orders", { all: true });
  const { data: clientData } = useListClients(undefined, {
    query: { enabled: can(user, "clients.view") } as never,
  });
  const clients = clientData ?? [];
  const { items: vendors } = usePagedList<PoVendor>("/api/vendors", { all: true });
  const { data: companyData } = useCompanySettings();
  const company = companyData ?? EMPTY_COMPANY;

  const selected = selectedState ? (orders ?? []).find((o) => o.id === selectedState.id) ?? selectedState : null;

  const refresh = () => {
    qc.invalidateQueries({ queryKey: getListPurchaseOrdersQueryKey() });
    qc.invalidateQueries({ queryKey: ["gst-summary"] });
  };

  const handleSaveReceipt = async (po: PurchaseOrder, values: ReceiptValues) => {
    try {
      await apiJson(`/api/purchase-orders/${encodeURIComponent(po.id)}/receipt`, { method: "PATCH", body: values });
      toast.success("Vendor receipt & GST Input Credit (ITC) saved!");
      refresh();
    } catch (err) {
      toast.error(errorMessage(err, "Failed to save receipt details"));
      throw err;
    }
  };

  const handleDownloadPdf = async (target: PurchaseOrder) => {
    if (downloadingId === target.id) return;
    setDownloadingId(target.id);
    try {
      const company = await ensureCompanySettings(qc);
      const vendorClient = clients.find((c) => c.id === target.clientId);
      const vendor = vendors.find((v) => v.id === target.vendorId);
      const party = vendor ?? vendorClient;
      const pdfData: PurchaseOrderPdfData = {
        id: target.id,
        number: target.number,
        orderDate: target.orderDate,
        deliveryDate: target.deliveryDate,
        status: target.status,
        currency: target.currency || "INR",
        gstType: target.gstType,

        vendorName: vendor?.name || vendorClient?.companyName || target.clientName || target.vendorNameSnapshot || "—",
        contactPerson: party?.contactPerson || undefined,
        vendorPhone: party?.phone || undefined,
        vendorEmail: party?.email || undefined,
        vendorGstin: target.vendorGstin || party?.gstin,
        vendorState: party?.state || undefined,
        vendorAddress: target.billingAddress || undefined,

        lineItems: (target.lineItems as unknown as LineItem[] | null) ?? [],
        // Stored (server) totals: shown as they are.
        subtotal: target.subtotal,
        taxAmount: target.taxAmount,
        cgstAmount: target.cgstAmount,
        sgstAmount: target.sgstAmount,
        igstAmount: target.igstAmount,
        discount: target.discount,
        discountType: target.discountType,
        total: target.total,

        notes: target.notes,
        termsAndConditions: target.termsAndConditions,
      };
      const html = buildPurchaseOrderHtml(pdfData, company);
      // false = the browser blocked the popup (a toast already says so)
      if (openPrintWindow(html, `PurchaseOrder-${target.number || "PO"}`)) {
        toast.success(`Purchase Order ${target.number ?? ""} PDF ready for download`);
      }
    } catch (error) {
      toast.error(errorMessage(error, "Failed to generate Purchase Order PDF"));
    } finally {
      setDownloadingId(null);
    }
  };

  const createMutation = useCreatePurchaseOrder({
    mutation: {
      onSuccess: () => {
        toast.success("Purchase Order created");
        refresh();
        setView("list");
      },
      onError: (err: unknown) => toast.error(errorMessage(err, "Failed to create PO")),
    },
  });

  const updateMutation = useUpdatePurchaseOrder({
    mutation: {
      onSuccess: (data) => {
        toast.success("Purchase Order updated");
        refresh();
        setSelected(data as PurchaseOrder);
        setEditMode(false);
        setView("detail");
      },
      onError: (err: unknown) => toast.error(errorMessage(err, "Failed to update PO")),
    },
  });

  const updateStatusMutation = useUpdatePurchaseOrder({
    mutation: {
      onSuccess: (data) => {
        toast.success("Purchase Order status updated");
        refresh();
        setSelected((prev) => (prev && prev.id === data.id ? (data as PurchaseOrder) : prev));
      },
      onError: (err: unknown) => toast.error(errorMessage(err, "Failed to update status")),
    },
  });

  const deleteMutation = useDeletePurchaseOrder({
    mutation: {
      onSuccess: () => {
        toast.success("Purchase Order deleted");
        refresh();
        setSelected(null);
        setView("list");
      },
      onError: (err: unknown) => toast.error(errorMessage(err, "Failed to delete the purchase order")),
    },
  });

  const changeStatus = async (po: PurchaseOrder, status: string) => {
    if (status === "CANCELLED" && !(await confirmAction({
      title: `Cancel purchase order ${po.number ?? ""}?`,
      description: "A cancelled order cannot be edited or reopened, and it no longer counts for input tax credit.",
      confirmLabel: "Cancel order",
    }))) return;
    updateStatusMutation.mutate({ id: po.id, data: { status } });
  };

  const confirmDelete = async (po: PurchaseOrder) => {
    if (deleteMutation.isPending) return;
    const ok = await confirmAction({
      title: `Delete purchase order ${po.number ?? ""}?`,
      description: "This action cannot be undone. A received purchase order cannot be deleted; cancel it instead.",
      confirmLabel: "Delete",
    });
    if (ok) deleteMutation.mutate({ id: po.id });
  };

  if (view === "detail" && selected) {
    return (
      <>
        <PoDetailView
          po={selected}
          company={company}
          vendor={clients.find((c) => c.id === selected.clientId)}
          downloading={downloadingId === selected.id}
          statusPending={updateStatusMutation.isPending}
          onBack={() => setView("list")}
          onStatus={(status) => changeStatus(selected, status)}
          onDownload={() => handleDownloadPdf(selected)}
          onEdit={() => { setEditMode(true); setView("form"); }}
          onDelete={() => confirmDelete(selected)}
          onLogReceipt={() => setReceiptTargetPo(selected)}
        />
        <PoReceiptDialog po={receiptTargetPo} onClose={() => setReceiptTargetPo(null)} onSubmit={handleSaveReceipt} />
      </>
    );
  }

  if (view === "form") {
    return (
      <PoFormView
        key={editMode && selected ? selected.id : "new"}
        editing={editMode ? selected : null}
        clients={clients}
        vendors={vendors ?? []}
        initialVendorId={initialVendorId}
        company={company}
        saving={createMutation.isPending || updateMutation.isPending}
        onCancel={() => setView(editMode && selected ? "detail" : "list")}
        onSubmit={(body) => {
          if (editMode && selected) updateMutation.mutate({ id: selected.id, data: body });
          else createMutation.mutate({ data: body });
        }}
      />
    );
  }

  return (
    <>
      <PoListView
        orders={orders ?? []}
        isLoading={isLoading}
        isError={isError}
        statusFilter={statusFilter}
        downloadingId={downloadingId}
        statusPending={updateStatusMutation.isPending}
        onStatusFilter={setStatusFilter}
        onNew={() => { setInitialVendorId(""); setEditMode(false); setSelected(null); setView("form"); }}
        onOpen={(po) => { setSelected(po); setView("detail"); }}
        onStatus={changeStatus}
        onLogReceipt={setReceiptTargetPo}
        onDownload={handleDownloadPdf}
      />
      <PoReceiptDialog po={receiptTargetPo} onClose={() => setReceiptTargetPo(null)} onSubmit={handleSaveReceipt} />
    </>
  );
}
