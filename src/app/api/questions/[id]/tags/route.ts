import { NextResponse } from "next/server";
import { z } from "zod";
import { checkAsker } from "@/lib/asker";
import { identityHash } from "@/lib/crypto";
import { serverEnv } from "@/lib/env";
import { apiError, clientIp, readJson } from "@/lib/http";
import { WRITE_LIMITS } from "@/lib/limits";
import { getQuestion } from "@/lib/queries";
import { enforceLimit } from "@/lib/rateLimit";
import { revalidatePublicContent } from "@/lib/revalidate";
import { setQuestionTags } from "@/lib/services/questionDetails";
import { firstIssue, questionTagsSchema } from "@/lib/validation";

// The asker (account or private asker cookie) picks up to 3 tags. Their pick replaces any house suggestion.
export async function PUT(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const question = await getQuestion(id);
  if (!question) return apiError(404, "not_found", "Question not found");
  const asker = await checkAsker(question);
  if (!asker.isAsker) return apiError(403, "forbidden", "Only the asker can change the tags");
  const key = asker.userId ?? `ip:${identityHash(clientIp(req), serverEnv.identityHashSecret)}`;
  const limited = await enforceLimit(WRITE_LIMITS.tagChange, key, "Too many tag changes this hour.");
  if (limited) return limited;
  const parsed = z.object({ tags: questionTagsSchema }).strict().safeParse(await readJson(req));
  if (!parsed.success) return apiError(400, "invalid_request", firstIssue(parsed.error));
  const tags = await setQuestionTags(id, parsed.data.tags, "asker").catch(() => null);
  if (!tags) return apiError(500, "update_failed", "Could not change the tags");
  revalidatePublicContent(id); // tags change hubs, related fixes and the sitemap
  return NextResponse.json({ tags });
}
