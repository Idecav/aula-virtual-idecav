import { createClient } from "npm:@supabase/supabase-js@2.49.1";

const BUCKET = "entregas-alumnos";
const ROOT = "assignment-submissions";
const RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
const MAX_DELETE_PER_RUN = 500;
const PAGE_SIZE = 1000;
const SUPABASE_URL = Deno.env.get("SUPABASE_URL");
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? Deno.env.get("SUPABASE_SECRET_KEY");
const CLEANUP_SECRET = Deno.env.get("ASSIGNMENT_CLEANUP_SECRET");

if (!SUPABASE_URL || !SERVICE_KEY || !CLEANUP_SECRET) {
  throw new Error("Supabase cleanup secrets are not configured.");
}

const storageAdmin = createClient(SUPABASE_URL, SERVICE_KEY, {
  auth: { autoRefreshToken: false, persistSession: false }
});

async function collectExpired(prefix: string, cutoff: number, paths: string[]) {
  let offset = 0;
  while (paths.length < MAX_DELETE_PER_RUN) {
    const { data, error } = await storageAdmin.storage.from(BUCKET).list(prefix, {
      limit: PAGE_SIZE,
      offset,
      sortBy: { column: "name", order: "asc" }
    });
    if (error) throw new Error(`Storage listing failed for ${prefix}: ${error.message}`);

    for (const entry of data || []) {
      if (paths.length >= MAX_DELETE_PER_RUN) break;
      const path = `${prefix}/${entry.name}`;
      if (entry.id === null) {
        await collectExpired(path, cutoff, paths);
        continue;
      }
      const createdAt = Date.parse(entry.created_at || "");
      if (Number.isFinite(createdAt) && createdAt <= cutoff) paths.push(path);
    }
    if (!data || data.length < PAGE_SIZE) break;
    offset += PAGE_SIZE;
  }
}

Deno.serve(async request => {
  if (request.method !== "POST") return Response.json({ error: "Method not allowed." }, { status: 405 });
  if (request.headers.get("x-cleanup-secret") !== CLEANUP_SECRET) {
    return Response.json({ error: "Unauthorized." }, { status: 401 });
  }

  try {
    const expiredPaths: string[] = [];
    await collectExpired(ROOT, Date.now() - RETENTION_MS, expiredPaths);
    for (let index = 0; index < expiredPaths.length; index += 100) {
      const { error } = await storageAdmin.storage.from(BUCKET).remove(expiredPaths.slice(index, index + 100));
      if (error) throw new Error(`Storage deletion failed: ${error.message}`);
    }
    return Response.json({ deleted: expiredPaths.length });
  } catch (error) {
    console.error("Assignment file cleanup failed.", error);
    return Response.json({ error: "Expired assignment files could not be deleted." }, { status: 500 });
  }
});
