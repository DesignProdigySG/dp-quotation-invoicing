import { timingSafeEqual } from "crypto";
import { NextRequest, NextResponse } from "next/server";
import { createServiceClient } from "@/lib/supabase/service";
import type { Db } from "@/lib/supabase/types";

// The agent API (app/api/agent/*) lets DP Agent Hub call a small set of
// fixed flows. Every request must carry `Authorization: Bearer
// <AGENT_API_KEY>`. With no key configured, every request is refused.
// Requests have no session, so they use the service client (RLS bypassed)
// and anything they create is owned by AGENT_OWNER_ID. See Decision 33.

function keyMatches(given: string, expected: string) {
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

export type AgentContext = { db: Db; ownerId: string };

export function authorizeAgent(
  req: NextRequest
): { ok: true; ctx: AgentContext } | { ok: false; res: NextResponse } {
  const expected = process.env.AGENT_API_KEY;
  const header = req.headers.get("authorization") || "";
  const given = header.startsWith("Bearer ") ? header.slice(7) : "";
  if (!expected || !given || !keyMatches(given, expected)) {
    return { ok: false, res: NextResponse.json({ error: "Unauthorized" }, { status: 401 }) };
  }
  const ownerId = process.env.AGENT_OWNER_ID;
  if (!ownerId) {
    return {
      ok: false,
      res: NextResponse.json({ error: "AGENT_OWNER_ID is not set" }, { status: 500 }),
    };
  }
  return { ok: true, ctx: { db: createServiceClient(), ownerId } };
}

export function agentError(message: string, status = 400) {
  return NextResponse.json({ error: message }, { status });
}
