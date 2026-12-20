import { arenaEnabled, problemData } from "@/lib/services/arena";

// GET /arena/{slug}/problems/{position}/data: a started problem's text attachment, as a plain-text
// download. 404 before the start, for drafts, and while ARENA_ENABLED is off.
export async function GET(_req: Request, { params }: { params: Promise<{ slug: string; position: string }> }) {
  if (!arenaEnabled()) return new Response("Not found", { status: 404 });
  const { slug, position } = await params;
  const p = Number(position);
  const found = await problemData(slug, p);
  if (!found) return new Response("Not found", { status: 404 });
  return new Response(found.data, {
    headers: {
      "content-type": "text/plain; charset=utf-8",
      "content-disposition": `attachment; filename="${slug}-${p}.txt"`,
      "x-content-type-options": "nosniff",
      "cache-control": "no-store",
    },
  });
}
