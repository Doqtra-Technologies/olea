import "server-only";
import { createClient } from "@supabase/supabase-js";
import type { Database } from "./database.types";

type SupabaseAdmin = ReturnType<typeof createClient<Database>>;

let client: SupabaseAdmin | null = null;

// Server-side Supabase client using the secret key (Postgres role service_role, which bypasses RLS).
// Created on first use so a missing configuration fails the request that needs it, not the build.
// supabase-js sends the key in the `apikey` header; for Data API requests it also sends it as the Bearer token.
export function getSupabaseAdmin(): SupabaseAdmin {
  if (client) return client;
  const url = process.env.SUPABASE_URL?.trim();
  const secretKey = process.env.SUPABASE_SECRET_KEY?.trim();
  // Error messages name the variables, never their values.
  if (!url || !secretKey) {
    throw new Error("Supabase is not configured: set SUPABASE_URL and SUPABASE_SECRET_KEY on the server.");
  }
  if (secretKey.startsWith("sb_publishable_")) {
    throw new Error("SUPABASE_SECRET_KEY holds a publishable key; the enquiry store needs the secret key.");
  }
  client = createClient<Database>(url, secretKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
  return client;
}
