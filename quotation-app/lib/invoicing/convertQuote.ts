import { addDaysToDateString } from "@/lib/format";
import type { Db } from "@/lib/supabase/types";

// Turns a quotation into a Draft invoice: copies its terms and line items,
// defaults the due date from the client's payment terms (Decision 24), then
// marks the quotation Invoiced. Shared by the convertQuotationToInvoice
// server action (session client, signed-in owner) and the agent API
// (service client, AGENT_OWNER_ID). Callers handle revalidatePath.
export async function convertQuoteToInvoice(db: Db, ownerId: string, quotationId: string) {
  const { data: quotation, error: qError } = await db
    .from("quotations")
    .select("*, quotation_line_items(*), clients(default_payment_terms_days)")
    .eq("id", quotationId)
    .single();

  if (qError || !quotation) throw new Error(qError?.message || "Quote not found");

  const client = (quotation as any).clients as {
    default_payment_terms_days: number | null;
  } | null;
  const dueDate = client?.default_payment_terms_days
    ? addDaysToDateString(quotation.quote_date, client.default_payment_terms_days)
    : null;

  const { data: invoice, error: invError } = await db
    .from("invoices")
    .insert({
      owner_id: ownerId,
      quotation_id: quotation.id,
      client_id: quotation.client_id,
      currency: quotation.currency,
      gst_rate: quotation.gst_rate,
      gst_applicable: quotation.gst_applicable,
      exchange_rate: quotation.exchange_rate,
      display_currency: quotation.display_currency,
      billing_address_id: quotation.billing_address_id,
      billing_address: quotation.billing_address,
      notes: quotation.notes,
      internal_notes: quotation.internal_notes,
      due_date: dueDate,
    })
    .select()
    .single();

  if (invError) throw new Error(invError.message);

  const lineItems = (quotation as any).quotation_line_items as {
    description: string;
    quantity: number;
    unit_price: number;
    sort_order: number;
  }[];

  if (lineItems.length > 0) {
    const { error: liError } = await db.from("invoice_line_items").insert(
      lineItems.map((li) => ({
        invoice_id: invoice.id,
        description: li.description,
        quantity: li.quantity,
        unit_price: li.unit_price,
        sort_order: li.sort_order,
      }))
    );
    if (liError) throw new Error(liError.message);
  }

  await db.from("quotations").update({ status: "Invoiced" }).eq("id", quotationId);

  return invoice;
}
