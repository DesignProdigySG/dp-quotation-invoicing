import { NextRequest, NextResponse } from "next/server";
import { authorizeAgent, agentError } from "@/lib/agent/auth";

export const dynamic = "force-dynamic";

// GET /api/agent/clients?q=acme — find clients by name (max 20).
export async function GET(req: NextRequest) {
  const auth = authorizeAgent(req);
  if (!auth.ok) return auth.res;
  const { db } = auth.ctx;

  const q = (req.nextUrl.searchParams.get("q") || "").trim();
  let query = db
    .from("clients")
    .select("id, name, default_currency, default_payment_terms_days")
    .order("name")
    .limit(20);
  if (q) query = query.ilike("name", `%${q.replace(/[%_,()]/g, " ")}%`);

  const { data, error } = await query;
  if (error) return agentError(error.message, 500);
  return NextResponse.json({ clients: data });
}
