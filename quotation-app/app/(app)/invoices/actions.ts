"use server";

import { randomUUID } from "crypto";
import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import type { LineItemInput } from "../quotes/actions";
import { getXeroClientForConnection } from "@/lib/xero/client";
import { describeXeroError } from "@/lib/xero/describeError";
import { computeInvoiceUpdateFromXero } from "@/lib/xero/applyXeroInvoiceToRow";
import type { AppStatus } from "@/lib/xero/nextAppStatus";
import { syncOpportunityStageForInvoice } from "@/lib/salesforce/opportunityStage";
import { pushInvoiceToXeroWith, refreshInvoiceFromXeroWith } from "@/lib/invoicing/xero";

export type InvoiceInput = {
  due_date: string | null;
  reference?: string | null;
  exchange_rate?: number | null;
  display_currency: "original" | "sgd";
  billing_address_id?: string | null;
  billing_address?: string | null;
  notes?: string;
  internal_notes?: string | null;
  line_items: LineItemInput[];
};

export type CreateInvoiceInput = {
  client_id: string;
  due_date: string | null;
  reference?: string | null;
  currency: string;
  gst_rate: number;
  gst_applicable: boolean;
  exchange_rate?: number | null;
  display_currency: "original" | "sgd";
  billing_address_id?: string | null;
  billing_address?: string | null;
  notes?: string;
  internal_notes?: string | null;
  external_quote_status: "has_external_quote" | "no_quote";
  external_quote_number?: string | null;
  line_items: LineItemInput[];
};

// Directly creates an invoice with no source quotation — mirrors
// convertQuotationToInvoice's insert shape (in ../quotes/actions.ts) but
// leaves quotation_id null and takes due_date/external_quote_* directly from
// the form instead of inheriting them from a quote.
export async function createInvoice(input: CreateInvoiceInput) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) throw new Error("Not signed in");

  const { data: invoice, error } = await supabase
    .from("invoices")
    .insert({
      owner_id: user.id,
      client_id: input.client_id,
      due_date: input.due_date,
      reference: input.reference || null,
      currency: input.currency,
      gst_rate: input.gst_rate,
      gst_applicable: input.gst_applicable,
      exchange_rate: input.exchange_rate ?? null,
      display_currency: input.display_currency,
      billing_address_id: input.billing_address_id ?? null,
      billing_address: input.billing_address ?? null,
      notes: input.notes || null,
      internal_notes: input.internal_notes || null,
      external_quote_status: input.external_quote_status,
      external_quote_number: input.external_quote_number || null,
    })
    .select()
    .single();

  if (error) throw new Error(error.message);

  if (input.line_items.length > 0) {
    const { error: liError } = await supabase.from("invoice_line_items").insert(
      input.line_items.map((li, idx) => ({
        invoice_id: invoice.id,
        description: li.description,
        quantity: li.quantity,
        unit_price: li.unit_price,
        sort_order: idx,
      }))
    );
    if (liError) throw new Error(liError.message);
  }

  revalidatePath("/invoices");
  revalidatePath("/board");
  return invoice;
}

const ALLOWED_EXTERNAL_QUOTE_TYPES = [
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
  "application/pdf",
];
const MAX_EXTERNAL_QUOTE_FILE_BYTES = 10 * 1024 * 1024;

// Mirrors uploadSignature (app/(app)/settings/actions.ts) exactly: never
// throws, validates type/size, uploads to a private per-owner Storage path.
export async function uploadExternalQuoteFile(
  invoiceId: string,
  formData: FormData
): Promise<{ error?: string }> {
  try {
    const supabase = await createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) return { error: "Unauthorized" };

    const file = formData.get("file");
    if (!(file instanceof File)) return { error: "No file provided" };
    if (!ALLOWED_EXTERNAL_QUOTE_TYPES.includes(file.type)) {
      return { error: "The quotation file must be a PNG, JPG, GIF, WEBP, or PDF" };
    }
    if (file.size > MAX_EXTERNAL_QUOTE_FILE_BYTES) {
      return { error: "The quotation file must be under 10MB" };
    }

    const path = `${user.id}/${randomUUID()}-${file.name}`;
    const { error: uploadError } = await supabase.storage
      .from("external-quotes")
      .upload(path, file, { contentType: file.type });
    if (uploadError) return { error: uploadError.message };

    const { error } = await supabase
      .from("invoices")
      .update({ external_quote_file_path: path })
      .eq("id", invoiceId);
    if (error) return { error: error.message };

    revalidatePath(`/invoices/${invoiceId}`);
    return {};
  } catch (e) {
    return { error: e instanceof Error ? e.message : "Unknown error" };
  }
}

export async function updateInvoice(id: string, input: InvoiceInput) {
  const supabase = await createClient();

  const { error } = await supabase
    .from("invoices")
    .update({
      due_date: input.due_date,
      reference: input.reference || null,
      exchange_rate: input.exchange_rate ?? null,
      display_currency: input.display_currency,
      billing_address_id: input.billing_address_id ?? null,
      billing_address: input.billing_address ?? null,
      notes: input.notes || null,
      internal_notes: input.internal_notes || null,
    })
    .eq("id", id);
  if (error) throw new Error(error.message);

  const { error: delError } = await supabase
    .from("invoice_line_items")
    .delete()
    .eq("invoice_id", id);
  if (delError) throw new Error(delError.message);

  if (input.line_items.length > 0) {
    const { error: liError } = await supabase.from("invoice_line_items").insert(
      input.line_items.map((li, idx) => ({
        invoice_id: id,
        description: li.description,
        quantity: li.quantity,
        unit_price: li.unit_price,
        sort_order: idx,
      }))
    );
    if (liError) throw new Error(liError.message);
  }

  revalidatePath("/invoices");
  revalidatePath(`/invoices/${id}`);
  revalidatePath("/board");
}

export async function setInvoiceStatus(id: string, status: "Draft" | "Sent" | "Paid") {
  const supabase = await createClient();
  const { error } = await supabase.from("invoices").update({ status }).eq("id", id);
  if (error) throw new Error(error.message);

  if (status === "Sent" || status === "Paid") {
    await syncOpportunityStageForInvoice(id);
  }

  revalidatePath("/invoices");
  revalidatePath(`/invoices/${id}`);
  revalidatePath("/board");
}

export async function deleteInvoice(id: string) {
  const supabase = await createClient();
  const { error } = await supabase.from("invoices").delete().eq("id", id);
  if (error) throw new Error(error.message);

  revalidatePath("/invoices");
  revalidatePath("/board");
}

// Never throws: failures come back as { error } and are also saved on the
// invoice row (xero_push_error). The logic lives in lib/invoicing/xero.ts so
// the agent API runs exactly the same push.
export async function pushInvoiceToXero(invoiceId: string): Promise<{ error?: string }> {
  const result = await pushInvoiceToXeroWith(await createClient(), invoiceId);
  if (!result.error) {
    revalidatePath(`/invoices/${invoiceId}`);
    revalidatePath("/invoices");
  }
  return result;
}

// Pulls the latest status (and number) from Xero for a pushed invoice. Same
// never-throw convention; logic in lib/invoicing/xero.ts.
export async function refreshInvoiceFromXero(invoiceId: string): Promise<{ error?: string }> {
  const result = await refreshInvoiceFromXeroWith(await createClient(), invoiceId);
  if (!result.error) {
    revalidatePath(`/invoices/${invoiceId}`);
    revalidatePath("/invoices");
  }
  return result;
}

export type CheckXeroStatusResult = {
  error?: string;
  checked: number;
  updatedToPaid: number;
  updatedToSent: number;
};

// Xero's own page size ceiling for a getInvoices request — chunk any
// larger candidate list so a big `iDs` filter can't hit a request-size limit.
const XERO_GET_INVOICES_CHUNK_SIZE = 100;

// Bulk counterpart to refreshInvoiceFromXero: checks every pushed invoice
// against Xero in as few API calls as possible (Xero's getInvoices supports
// fetching many specific invoices by ID in one call, unlike getInvoice which
// only takes one). Not just "not-yet-Paid" ones — a Paid invoice can still
// get voided in Xero afterward (e.g. a reversed payment), and that should be
// caught too, not just picked up if someone happens to click "Refresh from
// Xero" on that specific invoice. Each row's update is independent, so a
// Xero error partway through still leaves the successfully-checked rows
// correctly updated — the partial counts are returned alongside the error
// rather than treated as a failed transaction.
export async function checkInvoicesAgainstXero(): Promise<CheckXeroStatusResult> {
  const supabase = await createClient();

  const { data: candidates, error: fetchError } = await supabase
    .from("invoices")
    .select("id, status, invoice_number, xero_invoice_id")
    .not("xero_invoice_id", "is", null);

  if (fetchError) {
    return { error: fetchError.message, checked: 0, updatedToPaid: 0, updatedToSent: 0 };
  }
  if (!candidates || candidates.length === 0) {
    return { checked: 0, updatedToPaid: 0, updatedToSent: 0 };
  }

  let updatedToPaid = 0;
  let updatedToSent = 0;

  try {
    const { xero, tenantId } = await getXeroClientForConnection();
    const byXeroId = new Map(candidates.map((c) => [c.xero_invoice_id as string, c]));
    const ids = candidates.map((c) => c.xero_invoice_id as string);

    for (let i = 0; i < ids.length; i += XERO_GET_INVOICES_CHUNK_SIZE) {
      const chunk = ids.slice(i, i + XERO_GET_INVOICES_CHUNK_SIZE);
      const { body } = await xero.accountingApi.getInvoices(
        tenantId,
        undefined,
        undefined,
        undefined,
        chunk
      );

      for (const fetched of body.invoices || []) {
        const local = fetched.invoiceID ? byXeroId.get(fetched.invoiceID) : undefined;
        if (!local) continue;

        const update = computeInvoiceUpdateFromXero(
          { status: local.status as AppStatus, invoice_number: local.invoice_number ?? "" },
          fetched
        );

        const { error: updateError } = await supabase
          .from("invoices")
          .update(update)
          .eq("id", local.id);
        if (updateError) {
          return {
            error: updateError.message,
            checked: candidates.length,
            updatedToPaid,
            updatedToSent,
          };
        }

        if (update.status === "Paid") updatedToPaid++;
        else if (update.status === "Sent") updatedToSent++;

        if (update.status === "Sent" || update.status === "Paid") {
          await syncOpportunityStageForInvoice(local.id);
        }
      }
    }

    revalidatePath("/invoices");
    revalidatePath("/board");
    return { checked: candidates.length, updatedToPaid, updatedToSent };
  } catch (e) {
    return {
      error: describeXeroError(e),
      checked: candidates.length,
      updatedToPaid,
      updatedToSent,
    };
  }
}
