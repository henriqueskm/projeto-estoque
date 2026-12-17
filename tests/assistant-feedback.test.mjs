import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";

import { handleAssistantFeedbackPost, parseAssistantFeedbackBody } from "../lib/ai/assistant-feedback-http.ts";
import { writeAssistantFeedback } from "../lib/assistant-feedback.ts";
import { parseAssistantSession, serializeAssistantSession } from "../lib/assistant-session.ts";
import { emptyAssistantConversationContext } from "../lib/assistant-conversation.ts";
import { assistantReadViewCatalog } from "../lib/ai/assistant-agent.ts";

const messageId = "11111111-1111-4111-8111-111111111111";
const valid = { messageId, rating: "DOWN", question: "quantos MC 040 sem kit?", answer: "Não encontrei.", comment: " faltou o sem kit " };

test("avaliação: aceita 👍/👎, limpa textos e recusa campos estranhos", () => {
  assert.deepEqual(parseAssistantFeedbackBody(valid), { ...valid, comment: "faltou o sem kit" });
  assert.equal(parseAssistantFeedbackBody({ ...valid, comment: "   " }).comment, null);
  assert.equal(parseAssistantFeedbackBody({ ...valid, question: null }).question, null);
  assert.equal(parseAssistantFeedbackBody({ ...valid, answer: "x".repeat(5000) }).answer.length, 4000);
  assert.equal(parseAssistantFeedbackBody({ ...valid, rating: "MEH" }), null);
  assert.equal(parseAssistantFeedbackBody({ ...valid, messageId: "abc" }), null);
  assert.equal(parseAssistantFeedbackBody({ ...valid, answer: " " }), null);
  assert.equal(parseAssistantFeedbackBody({ ...valid, userId: messageId }), null);
});

function post(body, headers = {}) {
  return new Request("https://nk.test/api/assistant/feedback", {
    method: "POST", body: JSON.stringify(body),
    headers: { "content-type": "application/json", origin: "https://nk.test", "sec-fetch-site": "same-origin", ...headers },
  });
}

test("rota de avaliação: origem, corpo e respostas de cada resultado", async () => {
  let saved = null;
  const save = async (input) => { saved = input; return "saved"; };
  assert.equal((await handleAssistantFeedbackPost(post(valid, { origin: "https://evil.test" }), save)).status, 403);
  assert.equal((await handleAssistantFeedbackPost(post({ ...valid, rating: 1 }), save)).status, 400);
  assert.equal(saved, null);
  assert.equal((await handleAssistantFeedbackPost(post(valid), save)).status, 200);
  assert.equal(saved.rating, "DOWN");
  assert.equal((await handleAssistantFeedbackPost(post(valid), async () => "unauthenticated")).status, 401);
  assert.equal((await handleAssistantFeedbackPost(post(valid), async () => "forbidden")).status, 403);
  assert.equal((await handleAssistantFeedbackPost(post(valid), async () => { throw new Error("db"); })).status, 503);
});

test("a nota fica salva na conversa restaurada, só em respostas", () => {
  const state = { conversationId: "22222222-2222-4222-8222-222222222222", draft: "", scrollTop: 0,
    conversationContext: emptyAssistantConversationContext(),
    messages: [
      { id: "33333333-3333-4333-8333-333333333333", role: "user", content: "quantos 2A?" },
      { id: messageId, role: "assistant", content: "Tem 3.", feedback: "UP" },
    ] };
  const restored = parseAssistantSession(serializeAssistantSession(state));
  assert.ok(restored, "sessão deve ser restaurada");
  assert.equal(restored.messages[1].feedback, "UP");
  assert.equal(restored.messages[0].feedback, undefined);
});

test("migration: um voto por usuário e mensagem, sem apagar, e view para a Assistente", () => {
  const sql = readFileSync(new URL("../supabase/migrations/20261215012559_assistant_feedback.sql", import.meta.url), "utf8");
  assert.match(sql, /unique \(user_id, message_id\)/);
  assert.match(sql, /enable row level security/);
  assert.doesNotMatch(sql, /grant[^;]*delete/i);
  assert.match(sql, /with check \(user_id = \(select auth\.uid\(\)\)/);
  assert.match(sql, /create view assistant_read\.avaliacoes with \(security_invoker = true\)/);
  assert.match(assistantReadViewCatalog, /avaliacoes\(/);
});

// Same rules as the production table: unique (user, message) and no permission
// to update user_id or message_id.
function feedbackTable({ onInsert } = {}) {
  const rows = [];
  const updatable = ["user_name_snapshot", "rating", "question", "answer", "comment", "updated_at"];
  const client = { from(name) {
    assert.equal(name, "assistant_feedback");
    return {
      update(values) {
        const filters = {};
        const query = {
          eq(key, value) { filters[key] = value; return query; },
          async select() {
            if (Object.keys(values).some((key) => !updatable.includes(key))) return { data: null, error: { code: "42501" } };
            const matched = rows.filter((row) => Object.entries(filters).every(([key, value]) => row[key] === value));
            matched.forEach((row) => Object.assign(row, values));
            return { data: matched.map(() => ({ id: "x" })), error: null };
          },
        };
        return query;
      },
      async insert(row) {
        onInsert?.(rows);
        if (rows.some((item) => item.user_id === row.user_id && item.message_id === row.message_id)) return { error: { code: "23505" } };
        rows.push({ ...row });
        return { error: null };
      },
    };
  } };
  return { client, rows };
}

test("salva, troca a nota e comenta na mesma linha, com as permissões da tabela", async () => {
  const { client, rows } = feedbackTable();
  const input = { messageId, rating: "UP", question: null, answer: "Tem 3.", comment: null };
  assert.equal(await writeAssistantFeedback(client, "user-1", "Teste", input), "saved");
  assert.equal(await writeAssistantFeedback(client, "user-1", "Teste", { ...input, rating: "DOWN" }), "saved");
  assert.equal(await writeAssistantFeedback(client, "user-1", "Teste", { ...input, rating: "DOWN", comment: "faltou" }), "saved");
  assert.equal(rows.length, 1);
  assert.deepEqual([rows[0].rating, rows[0].comment], ["DOWN", "faltou"]);
  assert.equal(await writeAssistantFeedback(client, "user-2", "Outra", input), "saved");
  assert.equal(rows.length, 2, "cada usuário tem a sua avaliação");
});

test("dois toques ao mesmo tempo não viram erro", async () => {
  const { client, rows } = feedbackTable({ onInsert: (all) => {
    if (!all.length) all.push({ user_id: "user-1", message_id: messageId, rating: "UP" });
  } });
  assert.equal(await writeAssistantFeedback(client, "user-1", "Teste",
    { messageId, rating: "DOWN", question: null, answer: "x", comment: null }), "saved");
  assert.deepEqual(rows.map((row) => row.rating), ["DOWN"]);
});
