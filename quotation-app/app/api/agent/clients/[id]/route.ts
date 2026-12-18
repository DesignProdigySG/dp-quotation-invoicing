import { NextRequest, NextResponse } from "next/server";
import { revalidatePath } from "next/cache";
import { authorizeAgent, agentError } from "@/lib/agent/auth";
import { CLIENT_SELECT, parseClientFields, sameName, shapeClient } from "@/lib/agent/clientFields";

export const dynamic = "force-dynamic";

// GET /api/agent/clients/:id — one client's details, plus `missing`: what's
// still needed from the client (name, contact, email, billing address).
export async function GET(req: NextRequest, { params }: { params: { id: string } }) {
  const auth = authorizeAgent(req);
  if (!auth.ok) return auth.res;

  const { data, error } = await auth.ctx.db
    .from("clients")
    .select(CLIENT_SELECT)
    .eq("id", params.id)
    .maybeSingle();
  if (error) return agentError(error.message, 500);
  if (!data) return agentError("Client not found", 404);
  return NextResponse.json({ client: shapeClient(data) });
}

// PATCH /api/agent/clients/:id — change only the fields sent (e.g. the
// billing address a client replied with), as approved in DP Agent Hub's
// "Update client" card. Same fields and checks as creating. See Decision 39.
export async function PATCH(req: NextRequest, { params }: { params: { id: string } }) {
  const auth = authorizeAgent(req);
  if (!auth.ok) return auth.res;
  const { db, ownerId } = auth.ctx;

  let input: Record<string, unknown>;
  try {
    input = await req.json();
  } catch {
    return agentError("Send JSON");
  }
  const fields = parseClientFields(input);
  if ("error" in fields) return agentError(fields.error);
  if (Object.keys(fields).length === 0) return agentError("Send at least one field to change");

  if (fields.name) {
    const { data: others, error: listError } = await db
      .from("clients")
      .select("id, name")
      .eq("owner_id", ownerId)
      .neq("id", params.id);
    if (listError) return agentError(listError.message, 500);
    const same = (others || []).find((c) => sameName(c.name, fields.name!));
    if (same) return agentError(`Another client is already called "${same.name}"`, 409);
  }

  const { data, error } = await db
    .from("clients")
    .update({ ...fields, updated_at: new Date().toISOString() })
    .eq("id", params.id)
    .select(CLIENT_SELECT)
    .maybeSingle();
  if (error) return agentError(error.message, 500);
  if (!data) return agentError("Client not found", 404);

  revalidatePath("/clients");
  revalidatePath(`/clients/${params.id}`);
  return NextResponse.json({ client: shapeClient(data) });
}
