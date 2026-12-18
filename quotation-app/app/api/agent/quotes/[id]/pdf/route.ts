import { NextRequest, NextResponse } from "next/server";
import { authorizeAgent, agentError } from "@/lib/agent/auth";
import { renderQuotePdf } from "@/lib/pdf/renderQuotePdf";

export const dynamic = "force-dynamic";

// GET /api/agent/quotes/:id/pdf — the quote's PDF, exactly as the quote page
// serves it, for DP Agent Hub to attach to a draft reply. "Prepared by" uses
// the AGENT_OWNER_ID account, the owner of quotes the hub creates. See
// Decision 38.
export async function GET(req: NextRequest, { params }: { params: { id: string } }) {
  const auth = authorizeAgent(req);
  if (!auth.ok) return auth.res;
  const { db, ownerId } = auth.ctx;

  const { data: owner } = await db.auth.admin.getUserById(ownerId);
  const pdf = await renderQuotePdf(db, params.id, owner?.user?.email ?? null);
  if (pdf.kind === "missing") return agentError("Quote not found", 404);

  let bytes: Uint8Array<ArrayBuffer>;
  let type = "application/pdf";
  let filename = pdf.filename;
  if (pdf.kind === "external") {
    // An imported quote: the original file, which may be an image.
    const { data, error } = await db.storage.from("external-quotes").download(pdf.path);
    if (error || !data) return agentError("Could not load the original file", 500);
    bytes = new Uint8Array(await data.arrayBuffer());
    type = data.type || "application/octet-stream";
    const ext = pdf.path.match(/\.[A-Za-z0-9]{1,5}$/)?.[0] ?? "";
    filename = pdf.filename.replace(/\.pdf$/, ext);
  } else {
    bytes = new Uint8Array(pdf.buffer);
  }

  return new NextResponse(bytes, {
    headers: {
      "Content-Type": type,
      "Content-Disposition": `attachment; filename="${filename}"`,
    },
  });
}
