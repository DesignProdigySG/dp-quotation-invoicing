import { revalidatePath } from "next/cache";
import { NextRequest, NextResponse } from "next/server";
import { authorizeAgent, agentError } from "@/lib/agent/auth";
import { convertQuoteToInvoice } from "@/lib/invoicing/convertQuote";
import { INVOICE_SELECT, shapeInvoice, todaySg } from "@/lib/agent/shape";

export const dynamic = "force-dynamic";

// POST /api/agent/quotes/:id/invoice — the same flow as the quote page's
// "Convert to invoice": a Draft invoice with the quote's lines and terms.
// The agent version refuses a quote that is already invoiced, so a repeated
// call can't create a second invoice.
export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  const auth = authorizeAgent(req);
  if (!auth.ok) return auth.res;
  const { db, ownerId } = auth.ctx;

  const { data: quote, error } = await db
    .from("quotations")
    .select("id, status, invoices(id, invoice_number)")
    .eq("id", params.id)
    .maybeSingle();
  if (error) return agentError(error.message, 500);
  if (!quote) return agentError("Quote not found", 404);
  const existing = (quote as any).invoices as { id: string; invoice_number: string | null }[];
  if (quote.status === "Invoiced" || existing.length > 0) {
    return agentError(
      `This quote is already invoiced (${existing.map((i) => i.invoice_number || i.id).join(", ") || "status Invoiced"}).`,
      409
    );
  }

  let invoiceId: string;
  try {
    invoiceId = (await convertQuoteToInvoice(db, ownerId, params.id)).id;
  } catch (e) {
    return agentError(e instanceof Error ? e.message : "Could not create the invoice", 500);
  }

  revalidatePath("/quotes");
  revalidatePath("/invoices");
  revalidatePath("/board");

  const { data: invoice } = await db
    .from("invoices")
    .select(INVOICE_SELECT)
    .eq("id", invoiceId)
    .single();
  return NextResponse.json({ invoice: shapeInvoice(invoice, true, todaySg()) }, { status: 201 });
}
