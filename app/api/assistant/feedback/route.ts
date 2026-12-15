import { handleAssistantFeedbackPost } from "@/lib/ai/assistant-feedback-http";
import { saveAssistantFeedback } from "@/lib/assistant-feedback";

export async function POST(request: Request) {
  return handleAssistantFeedbackPost(request, saveAssistantFeedback);
}
