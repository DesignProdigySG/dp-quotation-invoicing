import { revalidatePath } from "next/cache";
import { NextRequest, NextResponse } from "next/server";
import { authorizeAgent, agentError } from "@/lib/agent/auth";
import { refreshInvoiceFromXeroWith } from "@/lib/invoicing/xero";
import { INVOICE_SELECT, shapeInvoice, todaySg } from "@/lib/agent/shape";

export const dynamic = "force-dynamic";

// POST /api/agent/invoices/:id/xero-refresh — the invoice page's "Refresh
// from Xero": copies Xero's status and invoice number onto the invoice.
export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  const auth = authorizeAgent(req);
  if (!auth.ok) return auth.res;
  const { db } = auth.ctx;

  const result = await refreshInvoiceFromXeroWith(db, params.id);
  if (result.error) {
    const status = result.error === "Invoice not found" ? 404 : 502;
    return agentError(result.error, status);
  }

  revalidatePath(`/invoices/${params.id}`);
  revalidatePath("/invoices");

  const { data: invoice } = await db
    .from("invoices")
    .select(INVOICE_SELECT)
    .eq("id", params.id)
    .single();
  return NextResponse.json({ invoice: shapeInvoice(invoice, false, todaySg()) });
}
