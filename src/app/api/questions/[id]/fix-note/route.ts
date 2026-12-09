import { NextResponse } from "next/server";
import { z } from "zod";
import { checkAsker } from "@/lib/asker";
import { identityHash } from "@/lib/crypto";
import { serverEnv } from "@/lib/env";
import { FIX_NOTE_MAX } from "@/lib/fixNote";
import { apiError, clientIp, readJson } from "@/lib/http";
import { WRITE_LIMITS } from "@/lib/limits";
import { getQuestion } from "@/lib/queries";
import { enforceLimit } from "@/lib/rateLimit";
import { saveFixNote } from "@/lib/services/fixNotes";
import { firstIssue } from "@/lib/validation";

const schema = z
  .object({
    report_id: z.string().uuid(),
    // Empty clears the note. The limit applies to what the asker typed; redaction never lengthens past it.
    note: z.string().max(FIX_NOTE_MAX, `At most ${FIX_NOTE_MAX} characters`),
  })
  .strict();

// "What fixed it": only the asker (account or private asker cookie) adds, edits or clears the note.
// Delegates can confirm outcomes, but the note is the asker's own words.
export async function PUT(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const question = await getQuestion(id);
  if (!question) return apiError(404, "not_found", "Question not found");
  const asker = await checkAsker(question);
  if (!asker.isAsker) return apiError(403, "forbidden", "Only the person who asked can say what fixed it");
  const key = asker.userId ?? `ip:${identityHash(clientIp(req), serverEnv.identityHashSecret)}`;
  const limited = await enforceLimit(WRITE_LIMITS.fixNote, key, "Too many note changes this hour.");
  if (limited) return limited;
  const parsed = schema.safeParse(await readJson(req));
  if (!parsed.success) return apiError(400, "invalid_request", firstIssue(parsed.error));
  const r = await saveFixNote({ questionId: id, reportId: parsed.data.report_id, note: parsed.data.note });
  if (!r.ok) return apiError(r.status, r.code, r.message);
  return NextResponse.json({ note: r.note, redactions: r.redactions });
}
