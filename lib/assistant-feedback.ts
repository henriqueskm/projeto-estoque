import "server-only";

import type { AssistantFeedbackInput, AssistantFeedbackSaveResult } from "@/lib/ai/assistant-feedback-http";
import { createClient } from "@/lib/supabase/server";

type FeedbackClient = Pick<Awaited<ReturnType<typeof createClient>>, "from">;

// The table only lets people update the rating columns, never the owner or the
// message. An upsert rewrites every column and is refused, so: update the
// existing rating and, when there is none, insert it.
export async function writeAssistantFeedback(
  supabase: FeedbackClient,
  userId: string,
  name: string,
  input: AssistantFeedbackInput,
): Promise<AssistantFeedbackSaveResult> {
  const values = {
    user_name_snapshot: name.slice(0, 200),
    rating: input.rating,
    question: input.question,
    answer: input.answer,
    comment: input.comment,
    updated_at: new Date().toISOString(),
  };
  const update = () => supabase.from("assistant_feedback").update(values)
    .eq("user_id", userId).eq("message_id", input.messageId).select("id");

  const updated = await update();
  if (updated.error) return failed("update", updated.error.code);
  if (updated.data.length > 0) return "saved";

  const inserted = await supabase.from("assistant_feedback")
    .insert({ ...values, user_id: userId, message_id: input.messageId });
  if (!inserted.error) return "saved";
  // Two quick taps: the other request created the row first.
  if (inserted.error.code !== "23505") return failed("insert", inserted.error.code);
  const retried = await update();
  return retried.error || retried.data.length === 0 ? failed("retry", retried.error?.code) : "saved";
}

function failed(step: string, code: string | undefined): "failed" {
  console.warn("assistant_feedback_failed", { step, code: code ?? null });
  return "failed";
}

export async function saveAssistantFeedback(input: AssistantFeedbackInput): Promise<AssistantFeedbackSaveResult> {
  const supabase = await createClient();
  const { data: claims } = await supabase.auth.getClaims();
  const userId = claims?.claims?.sub;
  if (!userId) return "unauthenticated";
  const { data: profile, error: profileError } = await supabase.from("profiles").select("name")
    .eq("id", userId).eq("is_active", true).maybeSingle();
  if (profileError) return "failed";
  const name = typeof profile?.name === "string" ? profile.name.trim() : "";
  if (!name) return "forbidden";
  return writeAssistantFeedback(supabase, userId, name, input);
}
