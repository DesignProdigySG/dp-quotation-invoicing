import { NextRequest, NextResponse } from "next/server";
import { authorizeAgent, agentError } from "@/lib/agent/auth";
import { parseHubEmail } from "@/lib/agent/emailInput";
import type { ClientForMatching } from "@/lib/email-quote/matchClient";
import { readEmailContent } from "@/lib/email-quote/processEmailContent";

export const dynamic = "force-dynamic";
export const maxDuration = 60; // client matching + extraction are model calls

// POST /api/agent/quotes/read-email — the same reading as the Gmail watcher
// (client matching tiers 0-2, extraction with PDFs and images), but nothing
// is saved and nothing goes to Slack or /review. DP Agent Hub prices the
// lines and a person approves the quote in the hub, which then creates it
// with POST /api/agent/quotes. Same input as /from-email. See Decision 38.
export async function POST(req: NextRequest) {
  const auth = authorizeAgent(req);
  if (!auth.ok) return auth.res;
  const { db, ownerId } = auth.ctx;

  let input: Record<string, unknown>;
  try {
    input = await req.json();
  } catch {
    return agentError("Send JSON");
  }
  const email = parseHubEmail(input);
  if ("error" in email) return agentError(email.error);

  const { data: clientsData, error: clientsError } = await db
    .from("clients")
    .select(
      "id, name, contact_email, billing_address, default_currency, default_gst_rate, display_currency_preference, ai_instructions"
    )
    .eq("owner_id", ownerId);
  if (clientsError) return agentError(clientsError.message, 500);
  const clients = (clientsData || []) as ClientForMatching[];

  let reading;
  try {
    reading = await readEmailContent(ownerId, clients, email);
  } catch (e) {
    return agentError(e instanceof Error ? e.message : "Could not read the email", 502);
  }
  if (reading.extracted.length === 0) {
    return agentError(`Could not find a quote request in "${email.subject || "this email"}"`, 422);
  }

  const c = reading.match?.client;
  return NextResponse.json({
    sender_email: reading.headerEmail,
    client: c
      ? {
          id: c.id,
          name: c.name,
          matched_by: reading.match!.source,
          default_currency: c.default_currency,
          default_gst_rate: Number(c.default_gst_rate),
        }
      : null,
    requests: reading.extracted.map((q) => ({
      client_name: q.client_name ?? null,
      items: (q.items || []).map((i) => ({
        description: i.description,
        quantity: Number(i.quantity) || 1,
      })),
      notes: q.notes ?? null,
    })),
  });
}
