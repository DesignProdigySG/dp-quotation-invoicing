import type { AttachmentContentBlock } from "@/lib/email-quote/gmailAttachments";

// The email DP Agent Hub hands over (POST /api/agent/quotes/from-email and
// /read-email): { subject, from, body, hub_ref, attachments: [{ filename,
// mime, data_base64 }] }. PDFs and images only, 10 files, about 4.5 MB in all.

const IMAGE_TYPES = ["image/jpeg", "image/png", "image/gif", "image/webp"] as const;
const MAX_FILES = 10;
const MAX_FILE_CHARS = 6_000_000; // base64 of all files together (~4.5 MB of files)
export const HUB_REF = /^gmail:[A-Za-z0-9_-]{1,100}$/;

type FileIn = { filename?: unknown; mime?: unknown; data_base64?: unknown };

export function str(v: unknown, max: number): string {
  return typeof v === "string" ? v.slice(0, max) : "";
}

export type HubEmail = {
  hubRef: string;
  from: string;
  subject: string;
  body: string;
  attachments: AttachmentContentBlock[];
};

export function parseHubEmail(input: Record<string, unknown>): HubEmail | { error: string } {
  const hubRef = str(input.hub_ref, 200);
  if (!HUB_REF.test(hubRef)) return { error: "hub_ref must look like gmail:<message id>" };
  const from = str(input.from, 500).trim();
  if (!from) return { error: "from is required" };
  const subject = str(input.subject, 1000);
  const body = str(input.body, 50_000);

  const files = Array.isArray(input.attachments) ? (input.attachments as FileIn[]) : [];
  if (files.length > MAX_FILES) return { error: `Send at most ${MAX_FILES} attachments` };
  let total = 0;
  const attachments: AttachmentContentBlock[] = [];
  for (const f of files) {
    const mime = str(f.mime, 100).toLowerCase();
    const data = str(f.data_base64, MAX_FILE_CHARS + 1);
    total += data.length;
    if (!data || total > MAX_FILE_CHARS) return { error: "Attachments are too large (4 MB in all)" };
    if (mime === "application/pdf") {
      attachments.push({ type: "document", source: { type: "base64", media_type: "application/pdf", data } });
    } else if ((IMAGE_TYPES as readonly string[]).includes(mime)) {
      attachments.push({
        type: "image",
        source: { type: "base64", media_type: mime as (typeof IMAGE_TYPES)[number], data },
      });
    } else {
      return { error: `${str(f.filename, 200) || "An attachment"}: only PDFs and images are read` };
    }
  }
  return { hubRef, from, subject, body, attachments };
}
