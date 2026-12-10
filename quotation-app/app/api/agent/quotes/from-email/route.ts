import { NextRequest, NextResponse } from "next/server";
import { revalidatePath } from "next/cache";
import { authorizeAgent, agentError } from "@/lib/agent/auth";
import type { ClientForMatching } from "@/lib/email-quote/matchClient";
import type { AttachmentContentBlock } from "@/lib/email-quote/gmailAttachments";
import { processEmailContent } from "@/lib/email-quote/processEmailContent";
import { postQuoteSuggestion } from "@/lib/slack/postQuoteSuggestion";

export const dynamic = "force-dynamic";
export const maxDuration = 60; // client matching + extraction are model calls

// POST /api/agent/quotes/from-email — DP Agent Hub read a quote-request email
// in its own mailbox (the accounts@ channel) and hands it over. It goes
// through exactly the same pipeline as the app's Gmail watcher
// (processEmailContent): match the client, extract each quote request (with
// PDFs and images), add them to the review inbox with a suggested client, and
// post each to Slack. Nothing is priced or sent here; a person reviews it in
// the app. `hub_ref` makes a repeated call return what the first one made.
// See Decision 37.

const IMAGE_TYPES = ["image/jpeg", "image/png", "image/gif", "image/webp"] as const;
const MAX_FILES = 10;
const MAX_FILE_CHARS = 6_000_000; // base64 of all files together (~4.5 MB of files)
const HUB_REF = /^gmail:[A-Za-z0-9_-]{1,100}$/;

type FileIn = { filename?: unknown; mime?: unknown; data_base64?: unknown };

function str(v: unknown, max: number): string {
  return typeof v === "string" ? v.slice(0, max) : "";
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
  if (!HUB_REF.test(hubRef)) return agentError("hub_ref must look like gmail:<message id>");
  const from = str(input.from, 500).trim();
  if (!from) return agentError("from is required");
  const subject = str(input.subject, 1000);
  const body = str(input.body, 50_000);

  const files = Array.isArray(input.attachments) ? (input.attachments as FileIn[]) : [];
  if (files.length > MAX_FILES) return agentError(`Send at most ${MAX_FILES} attachments`);
  let total = 0;
  const attachments: AttachmentContentBlock[] = [];
  for (const f of files) {
    const mime = str(f.mime, 100).toLowerCase();
    const data = str(f.data_base64, MAX_FILE_CHARS + 1);
    total += data.length;
    if (!data || total > MAX_FILE_CHARS) return agentError("Attachments are too large (4 MB in all)");
    if (mime === "application/pdf") {
      attachments.push({ type: "document", source: { type: "base64", media_type: "application/pdf", data } });
    } else if ((IMAGE_TYPES as readonly string[]).includes(mime)) {
      attachments.push({
        type: "image",
        source: { type: "base64", media_type: mime as (typeof IMAGE_TYPES)[number], data },
      });
    } else {
      return agentError(`${str(f.filename, 200) || "An attachment"}: only PDFs and images are read`);
    }
  }

  const messageRef = `hub:${hubRef.slice("gmail:".length)}`;
  const { data: earlier, error: earlierError } = await db
    .from("unmatched_email_quotes")
    .select("id, sender_email, suggested_client_id, suggested_client_source")
    .eq("owner_id", ownerId)
    .eq("gmail_message_id", messageRef);
  if (earlierError) return agentError(earlierError.message, 500);

  const { data: clientsData, error: clientsError } = await db
    .from("clients")
    .select(
      "id, name, contact_email, billing_address, default_currency, default_gst_rate, display_currency_preference, ai_instructions"
    )
    .eq("owner_id", ownerId);
  if (clientsError) return agentError(clientsError.message, 500);
  const clients = (clientsData || []) as ClientForMatching[];
  const clientName = (id: string | null) => clients.find((c) => c.id === id)?.name ?? null;
  const shape = (q: {
    id: string;
    sender_email: string;
    suggested_client_id: string | null;
    suggested_client_source: string | null;
  }) => ({
    id: q.id,
    sender_email: q.sender_email,
    suggested_client: q.suggested_client_id
      ? { id: q.suggested_client_id, name: clientName(q.suggested_client_id), source: q.suggested_client_source }
      : null,
  });
  const reviewUrl = process.env.APP_URL ? `${process.env.APP_URL.replace(/\/$/, "")}/review` : null;

  if (earlier && earlier.length > 0) {
    return NextResponse.json({ duplicate: true, requests: earlier.map(shape), review_url: reviewUrl });
  }

  let result;
  try {
    result = await processEmailContent(ownerId, clients, { subject, from, body, attachments, messageRef });
  } catch (e) {
    return agentError(e instanceof Error ? e.message : "Could not read the email", 502);
  }
  if (result.error) return agentError(result.error, 422);

  const warnings: string[] = [];
  for (const created of result.createdQuotes) {
    try {
      await postQuoteSuggestion({
        quoteId: created.id,
        ownerId,
        senderEmail: created.sender_email,
        senderName: created.sender_name,
        suggestedClientId: created.suggested_client_id,
        suggestedClientName: clientName(created.suggested_client_id),
        matchSource: created.suggested_client_source,
        allClients: clients.map((c) => ({ id: c.id, name: c.name })),
      });
    } catch (e) {
      // Same as the cron route: a Slack outage doesn't undo the extraction.
      warnings.push(`Slack notification failed: ${e instanceof Error ? e.message : "unknown error"}`);
    }
  }
  revalidatePath("/review");

  return NextResponse.json(
    {
      duplicate: false,
      requests: result.createdQuotes.map(shape),
      suggested: result.suggested,
      unmatched: result.unmatched,
      review_url: reviewUrl,
      ...(warnings.length ? { warnings } : {}),
    },
    { status: 201 }
  );
}
