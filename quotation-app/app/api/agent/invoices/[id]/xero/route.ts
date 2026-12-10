import { revalidatePath } from "next/cache";
import { NextRequest, NextResponse } from "next/server";
import { authorizeAgent, agentError } from "@/lib/agent/auth";
import { pushInvoiceToXeroWith } from "@/lib/invoicing/xero";
import { INVOICE_SELECT, shapeInvoice, todaySg } from "@/lib/agent/shape";

export const dynamic = "force-dynamic";

// POST /api/agent/invoices/:id/xero — the invoice page's "Push to Xero":
// creates the invoice in Xero as a DRAFT. The agent version only pushes a
// Draft invoice that hasn't been pushed before.
export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  const auth = authorizeAgent(req);
  if (!auth.ok) return auth.res;
  const { db } = auth.ctx;

  const { data: inv, error } = await db
    .from("invoices")
    .select("id, status, xero_invoice_id")
    .eq("id", params.id)
    .maybeSingle();
  if (error) return agentError(error.message, 500);
  if (!inv) return agentError("Invoice not found", 404);
  if (inv.xero_invoice_id) return agentError("This invoice is already in Xero.", 409);
  if (inv.status !== "Draft") {
    return agentError(`Only Draft invoices can be pushed (this one is ${inv.status}).`, 409);
  }

  const result = await pushInvoiceToXeroWith(db, params.id);
  if (result.error) return agentError(result.error, 502);

  revalidatePath(`/invoices/${params.id}`);
  revalidatePath("/invoices");

  const { data: invoice } = await db
    .from("invoices")
    .select(INVOICE_SELECT)
    .eq("id", params.id)
    .single();
  return NextResponse.json({ invoice: shapeInvoice(invoice, false, todaySg()) });
}
