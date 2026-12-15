import "server-only";

import type { AssistantFeedbackInput, AssistantFeedbackSaveResult } from "@/lib/ai/assistant-feedback-http";
import { createClient } from "@/lib/supabase/server";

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
  const { error } = await supabase.from("assistant_feedback").upsert({
    user_id: userId,
    user_name_snapshot: name.slice(0, 200),
    message_id: input.messageId,
    rating: input.rating,
    question: input.question,
    answer: input.answer,
    comment: input.comment,
    updated_at: new Date().toISOString(),
  }, { onConflict: "user_id,message_id" });
  return error ? "failed" : "saved";
}
