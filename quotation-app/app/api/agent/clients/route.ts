import { NextRequest, NextResponse } from "next/server";
import { revalidatePath } from "next/cache";
import { authorizeAgent, agentError } from "@/lib/agent/auth";
import { CLIENT_SELECT, parseClientFields, sameName, shapeClient } from "@/lib/agent/clientFields";
import { str } from "@/lib/agent/emailInput";
import { parseSenderEmail } from "@/lib/email-quote/parseSenderEmail";

export const dynamic = "force-dynamic";

// GET /api/agent/clients?q=acme — find clients by name (max 20).
export async function GET(req: NextRequest) {
  const auth = authorizeAgent(req);
  if (!auth.ok) return auth.res;
  const { db } = auth.ctx;

  const q = (req.nextUrl.searchParams.get("q") || "").trim();
  let query = db
    .from("clients")
    .select("id, name, contact_email, default_currency, default_gst_rate, default_payment_terms_days")
    .order("name")
    .limit(20);
  if (q) query = query.ilike("name", `%${q.replace(/[%_,()]/g, " ")}%`);

  const { data, error } = await query;
  if (error) return agentError(error.message, 500);
  return NextResponse.json({ clients: data });
}

// POST /api/agent/clients — create a client a person approved in DP Agent
// Hub (its "Is this a new client?" card). Fields as on the client form (see
// lib/agent/clientFields.ts), with the form's defaults: SGD, 9% GST, original
// currency on documents. A name that already exists (ignoring case) is
// refused with its id, so a retry can't make a second client.
// `sender_email`, when given, teaches the client matcher that this sender
// belongs to the new client. See Decision 39.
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
  if (!("name" in input)) return agentError("The client needs a name");
  const fields = parseClientFields(input);
  if ("error" in fields) return agentError(fields.error);

  const { data: existing, error: listError } = await db.from("clients").select("id, name").eq("owner_id", ownerId);
  if (listError) return agentError(listError.message, 500);
  const same = (existing || []).find((c) => sameName(c.name, fields.name!));
  if (same) {
    return NextResponse.json(
      { error: `A client called "${same.name}" already exists`, existing_client_id: same.id },
      { status: 409 }
    );
  }

  const { data, error } = await db
    .from("clients")
    .insert({
      default_currency: "SGD",
      default_gst_rate: 9,
      display_currency_preference: "original",
      ...fields,
      name: fields.name!,
      owner_id: ownerId,
    })
    .select(CLIENT_SELECT)
    .single();
  if (error) return agentError(error.message, 500);

  const sender = parseSenderEmail(str(input.sender_email, 320));
  if (sender) {
    await db.from("email_client_corrections").upsert(
      { owner_id: ownerId, sender_email: sender, client_id: data.id, updated_at: new Date().toISOString() },
      { onConflict: "owner_id,sender_email" }
    );
  }

  revalidatePath("/clients");
  const appUrl = process.env.APP_URL?.replace(/\/$/, "");
  return NextResponse.json(
    { client: shapeClient(data), app_url: appUrl ? `${appUrl}/clients/${data.id}` : null },
    { status: 201 }
  );
}
