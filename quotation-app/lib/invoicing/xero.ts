import { randomUUID } from "crypto";
import type { Db } from "@/lib/supabase/types";
import { getXeroClientForConnection } from "@/lib/xero/client";
import { findOrCreateXeroContact } from "@/lib/xero/contacts";
import { buildInvoicePayload } from "@/lib/xero/buildInvoicePayload";
import { describeXeroError } from "@/lib/xero/describeError";
import { computeInvoiceUpdateFromXero } from "@/lib/xero/applyXeroInvoiceToRow";
import type { AppStatus } from "@/lib/xero/nextAppStatus";
import { syncOpportunityStageForInvoice } from "@/lib/salesforce/opportunityStage";

// The Xero push and refresh, shared by the invoice server actions (session
// client) and the agent API (service client). Callers handle revalidatePath.

// Never throws — same convention as the Settings actions this mirrors:
// failures are returned as { error } and also persisted onto the invoice row
// (xero_push_error) so the state survives a page refresh and is visible to
// anyone looking at the invoice, not just whoever clicked the button.
export async function pushInvoiceToXeroWith(
  db: Db,
  invoiceId: string
): Promise<{ error?: string }> {
  const { data: invoice, error: fetchError } = await db
    .from("invoices")
    .select("*, clients(id, name, contact_email, xero_contact_id), invoice_line_items(*)")
    .eq("id", invoiceId)
    .single();

  if (fetchError || !invoice) {
    return { error: "Invoice not found" };
  }

  const client = (invoice as any).clients as {
    id: string;
    name: string;
    contact_email: string | null;
    xero_contact_id: string | null;
  } | null;
  if (!client) {
    return { error: "This invoice has no client on record" };
  }

  const lineItems = ((invoice as any).invoice_line_items || [])
    .sort((a: any, b: any) => a.sort_order - b.sort_order)
    .map((li: any) => ({
      description: li.description,
      quantity: li.quantity,
      unit_price: li.unit_price,
    }));

  async function recordFailure(message: string) {
    await db.from("invoices").update({ xero_push_error: message }).eq("id", invoiceId);
    return { error: message };
  }

  try {
    const { xero, tenantId, connection } = await getXeroClientForConnection(db);

    const contactId = await findOrCreateXeroContact(xero, tenantId, client);

    const payload = buildInvoicePayload(
      {
        invoice_date: invoice.invoice_date,
        due_date: invoice.due_date,
        reference: invoice.reference,
        currency: invoice.currency,
        exchange_rate: invoice.exchange_rate,
        gst_applicable: invoice.gst_applicable,
        gst_rate: invoice.gst_rate,
      },
      lineItems,
      contactId,
      connection
    );

    // Persist the idempotency key before calling Xero (or reuse one from a
    // prior failed attempt) so a crash between "Xero received it" and "we
    // recorded the result" can be retried safely without double-creating
    // the invoice in Xero.
    const idempotencyKey = invoice.xero_idempotency_key ?? randomUUID();
    if (!invoice.xero_idempotency_key) {
      await db
        .from("invoices")
        .update({ xero_idempotency_key: idempotencyKey })
        .eq("id", invoiceId);
    }

    let created;
    try {
      const { body } = await xero.accountingApi.createInvoices(
        tenantId,
        { invoices: [payload] },
        true,
        undefined,
        idempotencyKey
      );
      created = body.invoices?.[0];
    } catch (e) {
      // Xero rejects a retried idempotency key outright if the request body
      // differs from the original attempt ("used with a different
      // request") — confirmed directly, not theoretical: this happened when
      // retrying after fixing a bad tax-rate/account-code Settings mapping,
      // since that changes the payload. If Xero gave us any HTTP response at
      // all (even a rejection), the key is now spent for that payload, so
      // clear it — the next attempt (same or different data) needs a fresh
      // one. Only keep the key when there's truly no response at all (a
      // network/timeout failure where it's genuinely unknown whether Xero
      // received the request) — that's the one case where retrying with the
      // same key and same payload is both safe and necessary.
      const xeroResponded = !!(e && typeof e === "object" && "response" in (e as object));
      if (xeroResponded) {
        await db.from("invoices").update({ xero_idempotency_key: null }).eq("id", invoiceId);
      }
      return await recordFailure(describeXeroError(e));
    }
    if (!created?.invoiceID) {
      return await recordFailure("Xero didn't return a created invoice");
    }

    const { error: updateError } = await db
      .from("invoices")
      .update({
        xero_invoice_id: created.invoiceID,
        xero_status: created.status ? String(created.status) : null,
        xero_pushed_at: new Date().toISOString(),
        xero_push_error: null,
        // Prefer Xero's own generated number now that we don't send ours —
        // it usually assigns one immediately, but if the org has automatic
        // numbering off it can come back blank, in which case keep this
        // app's placeholder until a later "Refresh from Xero" picks up a
        // real one.
        invoice_number: created.invoiceNumber || invoice.invoice_number,
      })
      .eq("id", invoiceId);
    if (updateError) return { error: updateError.message };

    return {};
  } catch (e) {
    return await recordFailure(describeXeroError(e));
  }
}

// Pulls the latest status (and invoice number, once Xero has assigned one)
// for an invoice that's already been pushed. Manual button, not automatic
// polling/webhooks — confirmed with the user that's the simplest option and
// needs no extra Xero portal config. Same never-throw / persist-failure
// convention as pushInvoiceToXeroWith above.
export async function refreshInvoiceFromXeroWith(
  db: Db,
  invoiceId: string
): Promise<{ error?: string }> {
  const { data: invoice, error: fetchError } = await db
    .from("invoices")
    .select("xero_invoice_id, invoice_number, status")
    .eq("id", invoiceId)
    .single();

  if (fetchError || !invoice) {
    return { error: "Invoice not found" };
  }
  if (!invoice.xero_invoice_id) {
    return { error: "This invoice hasn't been pushed to Xero yet" };
  }

  async function recordFailure(message: string) {
    await db.from("invoices").update({ xero_push_error: message }).eq("id", invoiceId);
    return { error: message };
  }

  try {
    const { xero, tenantId } = await getXeroClientForConnection(db);

    const { body } = await xero.accountingApi.getInvoice(tenantId, invoice.xero_invoice_id);
    const fetched = body.invoices?.[0];
    if (!fetched) {
      return await recordFailure("Xero didn't return this invoice");
    }

    const update = computeInvoiceUpdateFromXero(
      { status: invoice.status as AppStatus, invoice_number: invoice.invoice_number ?? "" },
      fetched
    );

    const { error: updateError } = await db.from("invoices").update(update).eq("id", invoiceId);
    if (updateError) return { error: updateError.message };

    if (update.status === "Sent" || update.status === "Paid") {
      await syncOpportunityStageForInvoice(invoiceId, db);
    }

    return {};
  } catch (e) {
    return await recordFailure(describeXeroError(e));
  }
}
