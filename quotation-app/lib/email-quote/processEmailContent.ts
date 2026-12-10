import { createServiceClient } from "@/lib/supabase/service";
import { parseSenderEmail } from "./parseSenderEmail";
import { findClientByEmail, type ClientForMatching } from "./matchClient";
import { fuzzyMatchClient } from "./fuzzyMatchClient";
import { extractQuoteFromEmail } from "./extractQuoteFromEmail";
import { extractQuoteWithClientContext } from "./extractQuoteWithClientContext";
import { insertUnmatchedQuote } from "./insertUnmatchedQuote";
import type { AttachmentContentBlock } from "./gmailAttachments";
import type { Json } from "@/types/database.types";

export type CreatedQuoteSummary = {
  id: string;
  sender_email: string;
  sender_name: string | null;
  suggested_client_id: string | null;
  suggested_client_source: string | null;
};

type ClientMatch = {
  client: ClientForMatching;
  source: "correction" | "exact_email" | "email_domain" | "ai_fuzzy";
};

// Tier 0: a sender this app has been corrected about before (via Slack or the
// review page) is strictly more trustworthy than a fresh exact-email/domain
// guess — short-circuits the rest of the matcher the same way Tier 1 already
// does for a real exact-email hit.
async function findClientByPriorCorrection(
  ownerId: string,
  senderEmail: string,
  clients: ClientForMatching[]
): Promise<ClientMatch | null> {
  const supabase = createServiceClient();
  const { data } = await supabase
    .from("email_client_corrections")
    .select("client_id")
    .eq("owner_id", ownerId)
    .eq("sender_email", senderEmail.trim().toLowerCase())
    .maybeSingle();
  if (!data) return null;
  const client = clients.find((c) => c.id === data.client_id);
  return client ? { client, source: "correction" } : null;
}

export type EmailContent = {
  subject: string;
  from: string; // the From header, or a bare address
  body: string;
  attachments: AttachmentContentBlock[];
  // Stored as unmatched_email_quotes.gmail_message_id: the app's own Gmail
  // message id, or "hub:<id>" for email read by DP Agent Hub's mailbox.
  messageRef: string;
};

export type EmailContentResult = {
  quotesExtracted: number;
  suggested: number;
  unmatched: number;
  createdQuotes: CreatedQuoteSummary[];
  error?: string; // set when no quote request could be extracted
};

// One email's journey into the quote inbox, whoever read it: match the
// client (tiers 0-2), extract every quote request in it (tier 3), and add each
// to unmatched_email_quotes with its suggested client for a person to review.
// Shared by the Gmail pipeline (processGmailMessagesForConnection) and the
// agent API (POST /api/agent/quotes/from-email). An email with no quote
// request in it comes back with `error` set and nothing inserted.
export async function processEmailContent(
  ownerId: string,
  clients: ClientForMatching[],
  email: EmailContent
): Promise<EmailContentResult> {
  const { subject, from, body, attachments, messageRef } = email;
  const headerEmail = parseSenderEmail(from);

  // Tier 0: a previously-corrected sender (see findClientByPriorCorrection).
  let match: ClientMatch | null = headerEmail
    ? await findClientByPriorCorrection(ownerId, headerEmail, clients)
    : null;

  // Tier 1: deterministic (exact email, then same-domain fallback).
  if (!match && headerEmail) {
    match = findClientByEmail(clients, headerEmail);
  }

  // Tier 2: cheap fuzzy match, only if tiers 0-1 found nothing.
  if (!match) {
    const fuzzy = await fuzzyMatchClient({ subject, from, body, clients });
    if (fuzzy.client_id) {
      const client = clients.find((c) => c.id === fuzzy.client_id);
      if (client) match = { client, source: "ai_fuzzy" as const };
    }
  }

  // Tier 3: extraction — tailored if a client was identified, generic
  // otherwise. Returns an array: a single email (plus any attached
  // images/PDFs) can contain more than one distinct quote request.
  const extractedQuotes = match
    ? await extractQuoteWithClientContext({ subject, from, body, client: match.client, attachments })
    : await extractQuoteFromEmail({ subject, from, body, attachments });

  const result: EmailContentResult = {
    quotesExtracted: extractedQuotes.length,
    suggested: 0,
    unmatched: 0,
    createdQuotes: [],
  };
  if (extractedQuotes.length === 0) {
    result.error = `Could not extract any quote request from "${subject || messageRef}"`;
    return result;
  }

  for (const extracted of extractedQuotes) {
    const senderEmail = headerEmail || extracted.client_email;
    const senderName = extracted.client_name ?? null;
    const { id } = await insertUnmatchedQuote({
      owner_id: ownerId,
      sender_email: senderEmail,
      sender_name: senderName,
      subject,
      gmail_message_id: messageRef,
      parsed_data: extracted as unknown as Json,
      suggested_client_id: match?.client.id ?? null,
      suggested_client_source: match?.source ?? null,
    });
    result.createdQuotes.push({
      id,
      sender_email: senderEmail,
      sender_name: senderName,
      suggested_client_id: match?.client.id ?? null,
      suggested_client_source: match?.source ?? null,
    });
    if (match) result.suggested++;
    else result.unmatched++;
  }
  return result;
}
