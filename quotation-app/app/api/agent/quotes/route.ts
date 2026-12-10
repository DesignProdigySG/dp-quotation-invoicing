import { NextRequest, NextResponse } from "next/server";
import { authorizeAgent, agentError } from "@/lib/agent/auth";
import { QUOTE_SELECT, shapeQuote } from "@/lib/agent/shape";

export const dynamic = "force-dynamic";

const STATUSES = ["Draft", "Sent", "Accepted", "Invoiced"];

// GET /api/agent/quotes?client_id=&status=&q= — newest first (max 50).
// q matches the quote number or title.
export async function GET(req: NextRequest) {
  const auth = authorizeAgent(req);
  if (!auth.ok) return auth.res;
  const { db } = auth.ctx;

  const p = req.nextUrl.searchParams;
  const clientId = p.get("client_id");
  const status = p.get("status");
  const q = (p.get("q") || "").trim().replace(/[%_,()]/g, " ");
  if (status && !STATUSES.includes(status)) {
    return agentError(`status must be one of ${STATUSES.join(", ")}`);
  }

  let query = db
    .from("quotations")
    .select(QUOTE_SELECT)
    .order("quote_date", { ascending: false })
    .limit(50);
  if (clientId) query = query.eq("client_id", clientId);
  if (status) query = query.eq("status", status);
  if (q) query = query.or(`quote_number.ilike.%${q}%,title.ilike.%${q}%`);

  const { data, error } = await query;
  if (error) return agentError(error.message, 500);
  return NextResponse.json({ quotes: (data || []).map((row) => shapeQuote(row, false)) });
}
