import { NextRequest, NextResponse } from "next/server";
import { authorizeAgent, agentError } from "@/lib/agent/auth";
import { INVOICE_SELECT, shapeInvoice, todaySg } from "@/lib/agent/shape";

export const dynamic = "force-dynamic";

// GET /api/agent/invoices/:id — one invoice with its line items, totals and
// Xero state.
export async function GET(req: NextRequest, { params }: { params: { id: string } }) {
  const auth = authorizeAgent(req);
  if (!auth.ok) return auth.res;

  const { data, error } = await auth.ctx.db
    .from("invoices")
    .select(INVOICE_SELECT)
    .eq("id", params.id)
    .maybeSingle();
  if (error) return agentError(error.message, 500);
  if (!data) return agentError("Invoice not found", 404);
  return NextResponse.json({ invoice: shapeInvoice(data, true, todaySg()) });
}
