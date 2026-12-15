import { stockEntryRequestIsSameOrigin } from "@/lib/ai/stock-entry-http-contract";

export const assistantFeedbackBodyLimitBytes = 16 * 1024;
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export type AssistantFeedbackInput = {
  messageId: string;
  rating: "UP" | "DOWN";
  question: string | null;
  answer: string;
  comment: string | null;
};

export type AssistantFeedbackSaveResult = "saved" | "unauthenticated" | "forbidden" | "failed";

function optionalText(value: unknown, limit: number) {
  if (value === null || value === undefined) return null;
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed.slice(0, limit) : null;
}

export function parseAssistantFeedbackBody(value: unknown): AssistantFeedbackInput | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const allowed = ["messageId", "rating", "question", "answer", "comment"];
  if (Object.keys(record).some((key) => !allowed.includes(key))) return null;
  if (typeof record.messageId !== "string" || !uuidPattern.test(record.messageId)) return null;
  if (record.rating !== "UP" && record.rating !== "DOWN") return null;
  const question = optionalText(record.question, 2000);
  const answer = optionalText(record.answer, 4000);
  const comment = optionalText(record.comment, 500);
  if (question === undefined || comment === undefined || !answer) return null;
  return { messageId: record.messageId.toLowerCase(), rating: record.rating, question, answer, comment };
}

function json(body: unknown, status: number) {
  return Response.json(body, { status, headers: { "Cache-Control": "no-store, max-age=0" } });
}

export async function handleAssistantFeedbackPost(
  request: Request,
  save: (input: AssistantFeedbackInput) => Promise<AssistantFeedbackSaveResult>,
) {
  if (!stockEntryRequestIsSameOrigin(request)) return json({ error: "Origem da solicitação não permitida." }, 403);
  if (request.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase() !== "application/json") {
    return json({ error: "O conteúdo da solicitação deve ser JSON." }, 415);
  }
  let raw: string;
  try { raw = await request.text(); } catch { return json({ error: "Não foi possível ler a solicitação." }, 400); }
  if (new TextEncoder().encode(raw).byteLength > assistantFeedbackBodyLimitBytes) return json({ error: "Solicitação muito grande." }, 413);
  let body: unknown;
  try { body = JSON.parse(raw); } catch { return json({ error: "JSON inválido." }, 400); }
  const input = parseAssistantFeedbackBody(body);
  if (!input) return json({ error: "Avaliação inválida." }, 400);
  let result: AssistantFeedbackSaveResult;
  try { result = await save(input); } catch { result = "failed"; }
  switch (result) {
    case "saved": return json({ ok: true }, 200);
    case "unauthenticated": return json({ error: "Entre novamente para avaliar." }, 401);
    case "forbidden": return json({ error: "Seu perfil precisa estar ativo e com nome cadastrado." }, 403);
    default: return json({ error: "Não foi possível salvar a avaliação agora." }, 503);
  }
}
