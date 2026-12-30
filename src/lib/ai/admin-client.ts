import { dbAdmin } from '@/lib/db/admin';
import type { DbClient } from '@/lib/db/types';

export function supabaseAdmin(): DbClient {
  return dbAdmin();
}
