import { NextRequest, NextResponse } from "next/server";
import { revalidatePath } from "next/cache";
import { authorizeAgent, agentError } from "@/lib/agent/auth";
import { QUOTE_SELECT, shapeQuote, todaySg } from "@/lib/agent/shape";
import { str } from "@/lib/agent/emailInput";
import { parseSenderEmail } from "@/lib/email-quote/parseSenderEmail";
import { addDaysToDateString } from "@/lib/format";
import { BRAND } from "@/lib/pdf/brand";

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

// POST /api/agent/quotes — create a Draft quote that a person approved in DP
// Agent Hub (the hub's quote form: client, lines and prices). Body:
// { client_id, line_items: [{ description, quantity, unit_price }], title?,
// notes?, currency?, gst_applicable?, hub_ref, sender_email? }. Currency, GST
// rate, display currency, bill-to address and validity come from the client
// and the app's defaults, as on the quote form. `hub_ref` (gmail:<id>#<n> or
// task:<id>#<n>) is kept in internal_notes so a repeated call returns the
// first quote. `sender_email`, when given, teaches the client matcher that
// this sender belongs to this client (as confirming in Slack does). Nothing
// is sent. See Decision 38.

const HUB_QUOTE_REF = /^(gmail|task):[A-Za-z0-9_-]{1,100}(#\d{1,2})?$/;
const MAX_LINES = 50;

type LineIn = { description?: unknown; quantity?: unknown; unit_price?: unknown };

function hubNote(ref: string) {
  return `Made by DP Agent Hub (${ref})`;
}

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

  const hubRef = str(input.hub_ref, 200);
  if (!HUB_QUOTE_REF.test(hubRef)) return agentError("hub_ref must look like gmail:<id>#<n> or task:<id>#<n>");
  const clientId = str(input.client_id, 64);
  if (!clientId) return agentError("client_id is required");

  const raw = Array.isArray(input.line_items) ? (input.line_items as LineIn[]) : [];
  if (raw.length === 0) return agentError("Add at least one line item");
  if (raw.length > MAX_LINES) return agentError(`At most ${MAX_LINES} line items`);
  const lines: { description: string; quantity: number; unit_price: number }[] = [];
  for (const [i, li] of raw.entries()) {
    const description = str(li.description, 2000).trim();
    const quantity = Number(li.quantity);
    const unitPrice = Number(li.unit_price);
    if (!description) return agentError(`Line ${i + 1} needs a description`);
    if (!Number.isFinite(quantity) || quantity <= 0 || quantity > 1_000_000) {
      return agentError(`Line ${i + 1}: quantity must be more than 0`);
    }
    if (!Number.isFinite(unitPrice) || unitPrice < 0 || unitPrice > 1_000_000_000) {
      return agentError(`Line ${i + 1}: unit price must be 0 or more`);
    }
    lines.push({ description, quantity, unit_price: unitPrice });
  }

  const currencyIn = str(input.currency, 3).toUpperCase();
  if (currencyIn && !/^[A-Z]{3}$/.test(currencyIn)) return agentError("currency must be a 3-letter code");
  const gstApplicable = input.gst_applicable === undefined ? true : input.gst_applicable === true;

  const note = hubNote(hubRef);
  const { data: earlier, error: earlierError } = await db
    .from("quotations")
    .select(QUOTE_SELECT)
    .eq("owner_id", ownerId)
    .eq("internal_notes", note)
    .limit(1);
  if (earlierError) return agentError(earlierError.message, 500);
  if (earlier && earlier.length > 0) {
    return NextResponse.json({ duplicate: true, quote: shapeQuote(earlier[0], true) });
  }

  const { data: client, error: clientError } = await db
    .from("clients")
    .select("id, default_currency, default_gst_rate, display_currency_preference, billing_address")
    .eq("id", clientId)
    .maybeSingle();
  if (clientError) return agentError(clientError.message, 500);
  if (!client) return agentError("Client not found", 404);

  const currency = currencyIn || client.default_currency;
  const quoteDate = todaySg();
  const { data: quotation, error } = await db
    .from("quotations")
    .insert({
      owner_id: ownerId,
      client_id: client.id,
      quote_date: quoteDate,
      valid_until: addDaysToDateString(quoteDate, BRAND.quoteValidityDays),
      currency,
      gst_rate: client.default_gst_rate,
      gst_applicable: gstApplicable,
      // A foreign-currency quote needs an exchange rate before it can show
      // SGD, which the hub doesn't set; a person adds it in the app.
      display_currency: currency === "SGD" ? client.display_currency_preference : "original",
      billing_address: client.billing_address,
      title: str(input.title, 200).trim() || null,
      notes: str(input.notes, 5000).trim() || null,
      internal_notes: note,
    })
    .select("id")
    .single();
  if (error) return agentError(error.message, 500);

  const { error: liError } = await db.from("quotation_line_items").insert(
    lines.map((li, idx) => ({ quotation_id: quotation.id, ...li, sort_order: idx }))
  );
  if (liError) {
    await db.from("quotations").delete().eq("id", quotation.id);
    return agentError(liError.message, 500);
  }

  const sender = parseSenderEmail(str(input.sender_email, 320));
  if (sender) {
    await db.from("email_client_corrections").upsert(
      { owner_id: ownerId, sender_email: sender, client_id: client.id, updated_at: new Date().toISOString() },
      { onConflict: "owner_id,sender_email" }
    );
  }

  revalidatePath("/quotes");
  revalidatePath("/board");

  const { data: row } = await db.from("quotations").select(QUOTE_SELECT).eq("id", quotation.id).single();
  const appUrl = process.env.APP_URL?.replace(/\/$/, "");
  return NextResponse.json(
    {
      duplicate: false,
      quote: shapeQuote(row, true),
      app_url: appUrl ? `${appUrl}/quotes/${quotation.id}` : null,
    },
    { status: 201 }
  );
}
