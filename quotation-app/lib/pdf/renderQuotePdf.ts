import { createElement } from "react";
import { renderToBuffer } from "@react-pdf/renderer";
import DocumentPdf from "@/lib/pdf/DocumentPdf";
import { getSignatureDataUri } from "@/lib/profile/getSignatureDataUri";
import type { Db } from "@/lib/supabase/types";

export type QuotePdf =
  | { kind: "pdf"; buffer: Buffer; filename: string }
  // Imported from a document built outside the app: serve the original file
  // (in the external-quotes bucket) rather than a re-typed guess at it.
  | { kind: "external"; path: string; filename: string }
  | { kind: "missing" };

// A quotation's PDF, the same document whoever asks for it: the quote page
// (app/api/quotes/[id]/pdf, session client) or DP Agent Hub
// (app/api/agent/quotes/[id]/pdf, service client), which attaches it to a
// reply email.
export async function renderQuotePdf(
  db: Db,
  id: string,
  preparedByEmail: string | null
): Promise<QuotePdf> {
  const { data: quotation, error } = await db
    .from("quotations")
    .select("*, clients(name, billing_address), quotation_line_items(*)")
    .eq("id", id)
    .maybeSingle();
  if (error || !quotation) return { kind: "missing" };

  const filename = `${quotation.quote_number || quotation.id}.pdf`;
  if (quotation.external_quote_file_path) {
    return { kind: "external", path: quotation.external_quote_file_path, filename };
  }

  const { data: profile } = await db
    .from("profiles")
    .select("full_name, title, signature_path")
    .eq("owner_id", quotation.owner_id)
    .maybeSingle();
  const signatureDataUri = await getSignatureDataUri(db, profile?.signature_path ?? null);

  const lineItems = ((quotation as any).quotation_line_items || []).sort(
    (a: any, b: any) => a.sort_order - b.sort_order
  );

  const resolvedBillingAddress =
    quotation.billing_address ?? (quotation as any).clients?.billing_address ?? null;

  const buffer = await renderToBuffer(
    createElement(DocumentPdf, {
      docType: "QUOTATION",
      docNumber: quotation.quote_number || quotation.id,
      docDate: quotation.quote_date,
      status: quotation.status,
      client: { ...(quotation as any).clients, billing_address: resolvedBillingAddress },
      currency: quotation.currency,
      gstRate: quotation.gst_rate,
      gstApplicable: quotation.gst_applicable,
      exchangeRate: quotation.exchange_rate,
      displayCurrency: quotation.display_currency as "original" | "sgd",
      lineItems,
      notes: quotation.notes,
      preparedBy: profile?.full_name
        ? { name: profile.full_name, title: profile.title, signatureDataUri }
        : null,
      preparedByEmail,
      validUntil: quotation.valid_until ?? null,
    }) as Parameters<typeof renderToBuffer>[0]
  );
  return { kind: "pdf", buffer, filename };
}
