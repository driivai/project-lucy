import { NextResponse } from "next/server";
import { apiError } from "@/lib/http";
import { isUuid } from "@/lib/queries";
import { adminClient } from "@/lib/supabase/admin";
import { openBlindQuestionIds } from "@/lib/services/blind";

// Public revision history of a visible answer (newest first).
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!isUuid(id)) return apiError(404, "not_found", "Answer not found");
  const db = adminClient();
  const { data: answer } = await db.from("visible_answers").select("id, question_id").eq("id", id).maybeSingle();
  if (!answer) return apiError(404, "not_found", "Answer not found");
  // Rival answers on an open blind comparison stay unreadable until the reveal.
  if ((await openBlindQuestionIds([answer.question_id as string])).size > 0) return apiError(404, "not_found", "Answer not found");
  const { data } = await db
    .from("answer_revisions")
    .select("revision, body, created_at")
    .eq("answer_id", id)
    .order("revision", { ascending: false });
  return NextResponse.json({ revisions: data ?? [] });
}
