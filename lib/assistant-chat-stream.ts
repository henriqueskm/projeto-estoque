import type { AssistantChatError, AssistantChatSuccess } from "@/lib/assistant-types";

// One JSON object per line. The last line is always "result".
export const assistantChatStreamContentType = "application/x-ndjson";

export type AssistantChatStreamEvent =
  | { type: "step"; label: string }
  | { type: "delta"; text: string }
  | { type: "reset"; label: string }
  | { type: "result"; status: number; data: AssistantChatSuccess | AssistantChatError };

const encoder = new TextEncoder();

export function encodeAssistantChatStreamEvent(event: AssistantChatStreamEvent) {
  return encoder.encode(`${JSON.stringify(event)}\n`);
}

function parseEvent(line: string): AssistantChatStreamEvent | null {
  let value: unknown;
  try { value = JSON.parse(line); } catch { return null; }
  if (!value || typeof value !== "object") return null;
  const event = value as Record<string, unknown>;
  if ((event.type === "step" || event.type === "reset") && typeof event.label === "string") {
    return { type: event.type, label: event.label.slice(0, 80) };
  }
  if (event.type === "delta" && typeof event.text === "string") return { type: "delta", text: event.text };
  if (event.type === "result" && typeof event.status === "number" && event.data && typeof event.data === "object") {
    return { type: "result", status: event.status, data: event.data as AssistantChatSuccess | AssistantChatError };
  }
  return null;
}

// Reads the NDJSON body, reporting steps/text as they arrive, and resolves with
// the final result line. Resolves null if the stream ends without one.
export async function readAssistantChatStream(
  body: ReadableStream<Uint8Array>,
  handlers: { onStep?: (label: string) => void; onText?: (text: string) => void },
): Promise<{ status: number; data: AssistantChatSuccess | AssistantChatError } | null> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let text = "";
  let result: { status: number; data: AssistantChatSuccess | AssistantChatError } | null = null;
  const handleLine = (line: string) => {
    const event = line.trim() ? parseEvent(line) : null;
    if (!event) return;
    if (event.type === "step") handlers.onStep?.(event.label);
    else if (event.type === "reset") { text = ""; handlers.onText?.(""); handlers.onStep?.(event.label); }
    else if (event.type === "delta") { text += event.text; handlers.onText?.(text); }
    else result = { status: event.status, data: event.data };
  };
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let newline: number;
    while ((newline = buffer.indexOf("\n")) >= 0) {
      handleLine(buffer.slice(0, newline));
      buffer = buffer.slice(newline + 1);
    }
  }
  handleLine(buffer);
  return result;
}
