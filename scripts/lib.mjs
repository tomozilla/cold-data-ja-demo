// Shared helpers: sign in as the staff demo user with the publishable key.
// Env: SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, STAFF_EMAIL, STAFF_PASSWORD
import { createClient } from '@supabase/supabase-js';
import { createHash } from 'node:crypto';

export async function signIn(email = process.env.STAFF_EMAIL, password = process.env.STAFF_PASSWORD) {
  const sb = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_PUBLISHABLE_KEY, { auth: { persistSession: false } });
  const { error } = await sb.auth.signInWithPassword({ email, password });
  if (error) throw new Error(`sign in failed: ${error.message}`);
  return sb;
}

export const sha256 = (text) => createHash('sha256').update(text).digest('hex');
export const mb = (bytes) => (bytes / 1048576).toFixed(1) + ' MB';
