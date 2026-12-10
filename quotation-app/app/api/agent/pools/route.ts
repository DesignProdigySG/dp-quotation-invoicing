import { NextRequest, NextResponse } from "next/server";
import { authorizeAgent, agentError } from "@/lib/agent/auth";

export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// GET /api/agent/pools?client_id=<uuid> — a client's budget pools (e.g. MDF),
// read-only, as a flat list the caller can build into a tree via
// parent_pool_id. Each balance is pool_balance() (computed on read, SGD), the
// same figure the client page shows. Nothing here moves money. See Decision 36.
export async function GET(req: NextRequest) {
  const auth = authorizeAgent(req);
  if (!auth.ok) return auth.res;
  const { db } = auth.ctx;

  const clientId = (req.nextUrl.searchParams.get("client_id") || "").trim();
  if (!UUID.test(clientId)) return agentError("client_id must be a client's id");

  const { data: pools, error } = await db
    .from("pools")
    .select("id, name, parent_pool_id")
    .eq("client_id", clientId)
    .order("name")
    .limit(200);
  if (error) return agentError(error.message, 500);

  const out = [];
  for (const pool of pools || []) {
    const { data: balance, error: balErr } = await db.rpc("pool_balance", { p_pool_id: pool.id });
    if (balErr) return agentError(balErr.message, 500);
    out.push({ ...pool, balance: Number(balance ?? 0), currency: "SGD" });
  }
  return NextResponse.json({ pools: out });
}
