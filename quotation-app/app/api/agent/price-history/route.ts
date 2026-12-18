import { NextRequest, NextResponse } from "next/server";
import { authorizeAgent, agentError } from "@/lib/agent/auth";

export const dynamic = "force-dynamic";

// GET /api/agent/price-history?client_id=&q= — line items from past quotes,
// newest first (max 60), so DP Agent Hub can suggest a price for each line of
// a new quote. With client_id: that client's last 40 quotes, narrowed to
// lines whose description contains q (if given). With only q: matching lines
// from any client's quotes. A person checks every suggested price before the
// quote is created. See Decision 38.

type Line = {
  description: string;
  quantity: number;
  unit_price: number;
  currency: string;
  quote_number: string | null;
  quote_date: string;
  status: string;
  client: string | null;
};

const ID = /^[A-Za-z0-9_-]{1,64}$/;

export async function GET(req: NextRequest) {
  const auth = authorizeAgent(req);
  if (!auth.ok) return auth.res;
  const { db } = auth.ctx;

  const p = req.nextUrl.searchParams;
  const clientId = p.get("client_id") || "";
  const q = (p.get("q") || "").trim().slice(0, 100);
  if (clientId && !ID.test(clientId)) return agentError("client_id isn't a valid id");
  if (!clientId && q.length < 3) return agentError("Give a client_id, or a search of 3+ characters");

  const lines: Line[] = [];
  if (clientId) {
    const { data, error } = await db
      .from("quotations")
      .select(
        "quote_number, quote_date, status, currency, clients(name), quotation_line_items(description, quantity, unit_price, sort_order)"
      )
      .eq("client_id", clientId)
      .order("quote_date", { ascending: false })
      .limit(40);
    if (error) return agentError(error.message, 500);
    const needle = q.toLowerCase();
    for (const quote of (data || []) as any[]) {
      const items = [...(quote.quotation_line_items || [])].sort((a, b) => a.sort_order - b.sort_order);
      for (const li of items) {
        if (needle && !String(li.description).toLowerCase().includes(needle)) continue;
        lines.push({
          description: li.description,
          quantity: Number(li.quantity),
          unit_price: Number(li.unit_price),
          currency: quote.currency,
          quote_number: quote.quote_number,
          quote_date: quote.quote_date,
          status: quote.status,
          client: quote.clients?.name ?? null,
        });
      }
    }
  } else {
    const term = q.replace(/[%_,()\\]/g, " ");
    const { data, error } = await db
      .from("quotation_line_items")
      .select(
        "description, quantity, unit_price, quotations!inner(quote_number, quote_date, status, currency, clients(name))"
      )
      .ilike("description", `%${term}%`)
      .limit(200);
    if (error) return agentError(error.message, 500);
    for (const li of (data || []) as any[]) {
      const quote = li.quotations;
      lines.push({
        description: li.description,
        quantity: Number(li.quantity),
        unit_price: Number(li.unit_price),
        currency: quote.currency,
        quote_number: quote.quote_number,
        quote_date: quote.quote_date,
        status: quote.status,
        client: quote.clients?.name ?? null,
      });
    }
    lines.sort((a, b) => (a.quote_date < b.quote_date ? 1 : -1));
  }

  return NextResponse.json({ lines: lines.slice(0, 60) });
}
