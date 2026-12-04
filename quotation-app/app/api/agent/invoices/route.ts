import { NextRequest, NextResponse } from "next/server";
import { authorizeAgent, agentError } from "@/lib/agent/auth";
import { INVOICE_SELECT, shapeInvoice, todaySg } from "@/lib/agent/shape";

export const dynamic = "force-dynamic";

const STATUSES = ["Draft", "Sent", "Paid"];

// GET /api/agent/invoices?client_id=&status=&overdue=1 — newest first (max 50).
// overdue=1 means Sent with a due date before today (Singapore time).
export async function GET(req: NextRequest) {
  const auth = authorizeAgent(req);
  if (!auth.ok) return auth.res;
  const { db } = auth.ctx;

  const p = req.nextUrl.searchParams;
  const clientId = p.get("client_id");
  const status = p.get("status");
  const overdue = p.get("overdue") === "1" || p.get("overdue") === "true";
  if (status && !STATUSES.includes(status)) {
    return agentError(`status must be one of ${STATUSES.join(", ")}`);
  }
  const today = todaySg();

  let query = db
    .from("invoices")
    .select(INVOICE_SELECT)
    .order("invoice_date", { ascending: false })
    .limit(50);
  if (clientId) query = query.eq("client_id", clientId);
  if (overdue) query = query.eq("status", "Sent").lt("due_date", today);
  else if (status) query = query.eq("status", status);

  const { data, error } = await query;
  if (error) return agentError(error.message, 500);
  return NextResponse.json({
    today,
    invoices: (data || []).map((row) => shapeInvoice(row, false, today)),
  });
}
