import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/database.types";

// Either the signed-in session client (lib/supabase/server.ts) or the
// service client (lib/supabase/service.ts). Shared logic in lib/invoicing
// takes one of these so the same code serves the UI's server actions and
// the key-protected agent API.
export type Db = SupabaseClient<Database>;
