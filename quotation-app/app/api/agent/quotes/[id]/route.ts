import { NextRequest, NextResponse } from "next/server";
import { authorizeAgent, agentError } from "@/lib/agent/auth";
import { QUOTE_SELECT, shapeQuote } from "@/lib/agent/shape";

export const dynamic = "force-dynamic";

// GET /api/agent/quotes/:id — one quote with its line items and totals.
export async function GET(req: NextRequest, { params }: { params: { id: string } }) {
  const auth = authorizeAgent(req);
  if (!auth.ok) return auth.res;

  const { data, error } = await auth.ctx.db
    .from("quotations")
    .select(QUOTE_SELECT)
    .eq("id", params.id)
    .maybeSingle();
  if (error) return agentError(error.message, 500);
  if (!data) return agentError("Quote not found", 404);
  return NextResponse.json({ quote: shapeQuote(data, true) });
}
