import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { renderQuotePdf } from "@/lib/pdf/renderQuotePdf";

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  const pdf = await renderQuotePdf(supabase, id, user?.email ?? null);
  if (pdf.kind === "missing") {
    return NextResponse.json({ error: "Quotation not found" }, { status: 404 });
  }

  // Externally-sourced quotation (imported from a document built outside
  // the app) — serve the original file instead of a self-rendered PDF,
  // which would just be a re-typed guess at a document we already have.
  if (pdf.kind === "external") {
    const { data: signed } = await supabase.storage
      .from("external-quotes")
      .createSignedUrl(pdf.path, 60);
    if (!signed?.signedUrl) {
      return NextResponse.json({ error: "Could not load the original file" }, { status: 500 });
    }
    return NextResponse.redirect(signed.signedUrl);
  }

  return new NextResponse(new Uint8Array(pdf.buffer), {
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": `inline; filename="${pdf.filename}"`,
    },
  });
}
