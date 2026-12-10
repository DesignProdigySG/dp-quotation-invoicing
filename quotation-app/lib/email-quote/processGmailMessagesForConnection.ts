import {
  getGmailClientForConnection,
  decodeBody,
  type GmailConnection,
} from "./gmailClient";
import type { ClientForMatching } from "./matchClient";
import { collectAttachmentParts, fetchAttachmentContentBlocks } from "./gmailAttachments";
import { processEmailContent, type CreatedQuoteSummary } from "./processEmailContent";

export type { CreatedQuoteSummary };

export type ProcessSelectedResult = {
  processed: number;
  quotesExtracted: number;
  suggested: number;
  unmatched: number;
  failed: number;
  errors: string[];
  // Populated for every row inserted into unmatched_email_quotes this run —
  // callers with a notification channel (the cron route → Slack) use this to
  // know exactly what to announce without a second query. The existing
  // "Check now" UI flow ignores it.
  createdQuotes: CreatedQuoteSummary[];
};

// Session-independent core of the Gmail quote-intake pipeline: fetches each
// already-selected message from the connection's Gmail, then hands it to
// processEmailContent (matching, extraction, insertion into
// unmatched_email_quotes — shared with the agent API's quotes/from-email).
// Deliberately takes the connection/client list as plain data rather than
// deriving them from a signed-in session, so it can be called both from the
// "Check now" Server Action (settings/actions.ts, wrapped in requireUser())
// and from the scheduled cron route (no session at all) without duplicating
// this logic in two places.
export async function processGmailMessagesForConnection(
  connection: GmailConnection,
  clients: ClientForMatching[],
  messageIds: string[]
): Promise<ProcessSelectedResult> {
  const result: ProcessSelectedResult = {
    processed: 0,
    quotesExtracted: 0,
    suggested: 0,
    unmatched: 0,
    failed: 0,
    errors: [],
    createdQuotes: [],
  };

  const gmail = getGmailClientForConnection(connection);

  for (const messageId of messageIds) {
    try {
      const messageRes = await gmail.users.messages.get({
        userId: "me",
        id: messageId,
        format: "full",
      });
      const message = messageRes.data;
      const headers = message.payload?.headers || [];
      const subject = headers.find((h) => h.name === "Subject")?.value || "";
      const from = headers.find((h) => h.name === "From")?.value || "";
      const bodyText = decodeBody(message.payload);

      const attachmentParts = collectAttachmentParts(message.payload);
      const attachments =
        attachmentParts.length > 0
          ? await fetchAttachmentContentBlocks(gmail, messageId, attachmentParts)
          : [];

      const one = await processEmailContent(connection.owner_id, clients, {
        subject,
        from,
        body: bodyText,
        attachments,
        messageRef: messageId,
      });
      if (one.error) {
        result.failed++;
        result.errors.push(one.error);
      }
      result.quotesExtracted += one.quotesExtracted;
      result.suggested += one.suggested;
      result.unmatched += one.unmatched;
      result.createdQuotes.push(...one.createdQuotes);

      if (connection.processed_label_id) {
        await gmail.users.messages.modify({
          userId: "me",
          id: messageId,
          requestBody: { addLabelIds: [connection.processed_label_id] },
        });
      }

      result.processed++;
    } catch (e) {
      result.failed++;
      result.errors.push(e instanceof Error ? e.message : "Unknown error processing a message");
    }
  }

  return result;
}
