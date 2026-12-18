// The client fields DP Agent Hub may set (POST /api/agent/clients, PATCH
// /api/agent/clients/:id), with the same meaning as the client form
// (app/(app)/clients/ClientForm.tsx). Not the management fee, Xero link or
// Salesforce fields: a person sets those in the app. See Decision 39.

// What only the client can tell us. Currency, GST and payment terms are DP's
// own decisions, so they never count as missing.
export const NEEDED_FROM_CLIENT = ["name", "contact_name", "contact_email", "billing_address"] as const;

export const CLIENT_SELECT =
  "id, name, contact_name, contact_email, contact_phone, billing_address, default_currency, default_gst_rate, default_payment_terms_days, display_currency_preference, ai_instructions";

export type ClientFields = {
  name?: string;
  contact_name?: string | null;
  contact_email?: string | null;
  contact_phone?: string | null;
  billing_address?: string | null;
  ai_instructions?: string | null;
  default_currency?: string;
  default_gst_rate?: number;
  default_payment_terms_days?: number | null;
  display_currency_preference?: "original" | "sgd";
};

const TEXT: Record<string, number> = {
  name: 200,
  contact_name: 200,
  contact_email: 320,
  contact_phone: 50,
  billing_address: 1000,
  ai_instructions: 2000,
};
const EMAIL = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;

// The fields present in `input`, checked. Empty text clears a field (null);
// the name can't be cleared. Returns what's wrong instead, as a sentence.
export function parseClientFields(input: Record<string, unknown>): ClientFields | { error: string } {
  const out: ClientFields = {};
  for (const [key, max] of Object.entries(TEXT)) {
    if (!(key in input)) continue;
    const v = input[key];
    if (v !== null && typeof v !== "string") return { error: `${key} must be text` };
    const text = (v ?? "").trim();
    if (text.length > max) return { error: `${key} is too long (${max} characters at most)` };
    if (key === "name" && !text) return { error: "The client needs a name" };
    if (key === "contact_email" && text && !EMAIL.test(text)) {
      return { error: "contact_email isn't an email address" };
    }
    (out as Record<string, unknown>)[key] = key === "contact_email" ? text.toLowerCase() || null : text || null;
  }
  if ("default_currency" in input) {
    const c = String(input.default_currency ?? "").trim().toUpperCase();
    if (!/^[A-Z]{3}$/.test(c)) return { error: "default_currency must be a 3-letter code" };
    out.default_currency = c;
  }
  if ("default_gst_rate" in input) {
    const r = Number(input.default_gst_rate);
    if (input.default_gst_rate === null || !Number.isFinite(r) || r < 0 || r > 100) {
      return { error: "default_gst_rate must be a percentage from 0 to 100" };
    }
    out.default_gst_rate = r;
  }
  if ("default_payment_terms_days" in input) {
    const v = input.default_payment_terms_days;
    if (v === null || v === "") {
      out.default_payment_terms_days = null;
    } else {
      const d = Number(v);
      if (!Number.isInteger(d) || d < 0 || d > 365) {
        return { error: "default_payment_terms_days must be whole days from 0 to 365" };
      }
      out.default_payment_terms_days = d;
    }
  }
  if ("display_currency_preference" in input) {
    const p = input.display_currency_preference;
    if (p !== "original" && p !== "sgd") return { error: "display_currency_preference must be original or sgd" };
    out.display_currency_preference = p;
  }
  return out;
}

// A client as the agent API returns it: its fields plus what's still needed
// from the client before it can be invoiced properly.
export function shapeClient(c: any) {
  return {
    id: c.id,
    name: c.name,
    contact_name: c.contact_name,
    contact_email: c.contact_email,
    contact_phone: c.contact_phone,
    billing_address: c.billing_address,
    default_currency: c.default_currency,
    default_gst_rate: Number(c.default_gst_rate),
    default_payment_terms_days: c.default_payment_terms_days,
    display_currency_preference: c.display_currency_preference,
    ai_instructions: c.ai_instructions,
    missing: NEEDED_FROM_CLIENT.filter((k) => !String(c[k] ?? "").trim()),
  };
}

// Same name, ignoring case and spacing: "ACME  pte ltd" is "Acme Pte Ltd".
export function sameName(a: string, b: string) {
  const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, " ");
  return norm(a) === norm(b);
}
