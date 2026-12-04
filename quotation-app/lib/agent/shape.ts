import { computeTotals } from "@/lib/format";

// What the agent API returns: only the fields an agent needs to find, check
// and invoice a quote. No tokens, Xero/Salesforce internals, file paths or
// client contact details. Totals always come from computeTotals, so the
// agent never does the arithmetic itself.

type LineItem = { description: string; quantity: number; unit_price: number; sort_order: number };

function lines(items: LineItem[] | null | undefined) {
  return [...(items || [])]
    .sort((a, b) => a.sort_order - b.sort_order)
    .map((li) => ({
      description: li.description,
      quantity: Number(li.quantity),
      unit_price: Number(li.unit_price),
      amount: Number(li.quantity) * Number(li.unit_price),
    }));
}

function totals(items: LineItem[] | null | undefined, gstApplicable: boolean, gstRate: number) {
  const t = computeTotals(items || [], gstApplicable ? gstRate : 0);
  return { subtotal: t.subtotal, gst: t.gstAmount, total: t.total };
}

export const QUOTE_SELECT =
  "id, quote_number, title, quote_date, valid_until, status, currency, gst_applicable, gst_rate, client_id, clients(name), quotation_line_items(description, quantity, unit_price, sort_order), invoices(id, invoice_number, status)";

export function shapeQuote(q: any, withLines: boolean) {
  return {
    id: q.id,
    quote_number: q.quote_number,
    title: q.title,
    client: { id: q.client_id, name: q.clients?.name ?? null },
    quote_date: q.quote_date,
    valid_until: q.valid_until,
    status: q.status,
    currency: q.currency,
    gst_rate: q.gst_applicable ? Number(q.gst_rate) : 0,
    ...totals(q.quotation_line_items, q.gst_applicable, Number(q.gst_rate)),
    invoices: (q.invoices || []).map((i: any) => ({
      id: i.id,
      invoice_number: i.invoice_number,
      status: i.status,
    })),
    ...(withLines ? { line_items: lines(q.quotation_line_items) } : {}),
  };
}

export const INVOICE_SELECT =
  "id, invoice_number, reference, invoice_date, due_date, status, currency, gst_applicable, gst_rate, client_id, quotation_id, xero_status, xero_pushed_at, xero_push_error, clients(name), quotations(quote_number), invoice_line_items(description, quantity, unit_price, sort_order)";

export function shapeInvoice(i: any, withLines: boolean, today: string) {
  const overdue = i.status === "Sent" && !!i.due_date && i.due_date < today;
  return {
    id: i.id,
    invoice_number: i.invoice_number,
    reference: i.reference,
    client: { id: i.client_id, name: i.clients?.name ?? null },
    quote: i.quotation_id
      ? { id: i.quotation_id, quote_number: i.quotations?.quote_number ?? null }
      : null,
    invoice_date: i.invoice_date,
    due_date: i.due_date,
    status: i.status,
    overdue,
    currency: i.currency,
    gst_rate: i.gst_applicable ? Number(i.gst_rate) : 0,
    ...totals(i.invoice_line_items, i.gst_applicable, Number(i.gst_rate)),
    xero: {
      pushed: !!i.xero_pushed_at,
      status: i.xero_status,
      error: i.xero_push_error,
    },
    ...(withLines ? { line_items: lines(i.invoice_line_items) } : {}),
  };
}

// Today's date in Singapore, as YYYY-MM-DD, for "overdue".
export function todaySg() {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Singapore" }).format(new Date());
}
