import assert from "node:assert/strict";
import test from "node:test";

import { answerAssistantQuestion } from "../lib/ai/assistant.ts";
import { transcribeAssistantVoiceWithOpenAI } from "../lib/ai/assistant-voice-transcription.ts";
import { routeManualStockEntryAction } from "../lib/ai/manual-stock-entry-routing.ts";
import { routeManualStockOutputAction } from "../lib/ai/manual-stock-output-routing.ts";
import { normalizeSpokenStockCodes, separateQuantityFromCode } from "../lib/ai/spoken-stock-codes.ts";

test("prints: fala com quantidade e código vira um item só", () => {
  for (const [spoken, expected] of [
    ["Dê entrada em um H pra mim, por favor.", "Dê entrada em 1 do 1H pra mim, por favor."],
    ["Um, um H.", "1 do 1H."],
    ["Dê entrada em 1, 2A.", "Dê entrada em 1 do 2A."],
    ["Dê entrada em um, dois A.", "Dê entrada em 1 do 2A."],
    ["Dê baixa em dois, 1 B", "Dê baixa em 2 do 1B"],
    ["Dê entrada em 1, 2A e 2, 1B.", "Dê entrada em 1 do 2A e 2 do 1B."],
    ["Vendi um H hoje", "Vendi 1 do 1H hoje"],
    ["Quantos um H eu tenho no estoque?", "Quantos 1H eu tenho no estoque?"],
    ["Dê entrada em dois um H", "Dê entrada em dois 1H"],
  ]) assert.equal(normalizeSpokenStockCodes(spoken), expected, spoken);
});

test("a frase corrigida prepara exatamente o item falado", () => {
  for (const [spoken, quantity, targetQuery] of [
    ["Dê entrada em um H pra mim, por favor.", 1, "1H"],
    ["Dê entrada em 1, 2A.", 1, "2A"],
    ["Dê entrada em dois um H", 2, "1H"],
  ]) {
    const route = routeManualStockEntryAction(normalizeSpokenStockCodes(spoken));
    assert.equal(route.kind, "ACTION", spoken);
    assert.equal(route.request.quantity, quantity, spoken);
    assert.equal(route.request.targetQuery, targetQuery, spoken);
  }
});

test("por favor e pra mim não grudam no código, na entrada e na saída", () => {
  const output = routeManualStockOutputAction("Dê baixa em 1 do 1H pra mim, por favor.");
  assert.deepEqual([output.kind, output.request.targetQuery], ["ACTION", "1H"]);
});

test("frases comuns e listas de códigos não mudam", () => {
  for (const message of [
    "Quantos 1, 2A e 3B eu tenho?", "Tem um a mais?", "Dê entrada em 10 do 2A e 5 do 1B", "Dê entrada em 1, 2A, 3B",
    "Dê entrada em 2A", "Dê entrada em um 2A", "Mostre o pedido 41361", "1, 2A", "Dê entrada em 3 KT-18",
    "Comprei um Uno", "Um e outro",
  ]) assert.equal(normalizeSpokenStockCodes(message), message, message);
  assert.equal(separateQuantityFromCode("Um, um H."), "Um, um H.", "texto digitado só muda em comando de estoque");
});

test("texto digitado com vírgula também vira quantidade e código", async () => {
  const seen = [];
  await answerAssistantQuestion("Dê entrada em 1, 2A.", null, null, null, "Teste", "user-1", "Teste",
    null, null, null, null, null, null, [],
    { itemReferenceKind: null, lastIntent: null, statisticsPeriod: null, statisticsIntent: null, statisticsCode: null }, {
      agentEnabled: false,
      semanticRouter: async ({ message }) => { seen.push(message); return { status: "FALLBACK" }; },
      manualStockEntryPreview: async (request) => { seen.push(request); return { message: "ok" }; },
    });
  assert.equal(seen[0], "Dê entrada em 1 do 2A.");
  assert.deepEqual(seen.at(-1), { quantity: 1, targetQuery: "2A", requestedIdentity: null });
});

test("a transcrição já sai corrigida", async () => {
  const transcript = await transcribeAssistantVoiceWithOpenAI({
    file: new File(["x"], "a.webm", { type: "audio/webm" }), apiKey: "mock-only",
    fetcher: async () => Response.json({ text: "Dê entrada em 1, 2A." }),
  });
  assert.equal(transcript, "Dê entrada em 1 do 2A.");
});
