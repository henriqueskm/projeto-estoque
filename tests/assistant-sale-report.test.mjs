import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { answerAssistantQuestion } from "../lib/ai/assistant.ts";
import { routeSaleReport } from "../lib/ai/sale-report-routing.ts";
import { addAssistantConversationalCopy } from "../lib/assistant-conversation.ts";
import { getInventoryMinimumNote } from "../lib/assistant-data.ts";

const context = { itemReferenceKind: null, lastIntent: null, statisticsPeriod: null, statisticsIntent: null, statisticsCode: null };
const ask = (message, dependencies) => answerAssistantQuestion(
  message, null, null, null, "Teste", "user-1", "Teste", null, null, null, null, null, null, [], context, dependencies);

const single = (message) => {
  const sale = routeSaleReport(message);
  assert.equal(sale?.kind, "OUTPUT", message);
  assert.equal(sale.route.kind, "ACTION", message);
  return [sale.route.request.quantity, sale.route.request.targetQuery];
};

test("entende a venda contada de vários jeitos", () => {
  for (const message of [
    "vendi um 2C", "Vendi 1 2C", "vendi 2C", "Vendi o 2C!", "Hoje vendi um 2C", "Vendemos uma unidade do 2C",
    "acabei de vender um 2C", "Oi, vendi um 2C agora há pouco", "vendi um 2C no mercado livre hoje",
    "vendi um 2C, dá baixa?", "Vendi um 2C e quero dar baixa no estoque", "vendi um 2C para um cliente por R$ 500,00",
    "fiz uma venda de um 2C", "boa notícia! vendi um 2C",
  ]) assert.deepEqual(single(message), [1, "2C"], message);
  assert.deepEqual(single("vendi 3 do 1B"), [3, "1B"]);
  assert.deepEqual(single("vendi dois KT-18"), [2, "KT-18"]);
  assert.deepEqual(single("vendi um 1H completo"), [1, "1H completo"]);
});

test("vários itens vendidos viram uma baixa em lote", () => {
  for (const message of ["vendi 1 2C e 2 1B", "vendi um 2C e dois do 1B", "Vendi 1 do 2C, 2 do 1B hoje"]) {
    const sale = routeSaleReport(message);
    assert.equal(sale?.route?.kind, "BATCH_ACTION", message);
    assert.deepEqual(sale.route.lines.map((line) => [line.quantity, line.targetQuery]), [[1, "2C"], [2, "1B"]], message);
  }
});

test("pergunta ou relatório de vendas não vira baixa", () => {
  for (const message of [
    "quantos 2C vendi hoje?", "vendi quantos 2C?", "vendi um 2C?", "não vendi o 2C", "vendi 10 2C esse mês",
    "o que eu vendi hoje?", "qual vendeu mais?", "já vendi 2 do 1B", "quero vender um 2C", "vendeu 2C?",
  ]) assert.equal(routeSaleReport(message), null, message);
  for (const message of ["vendi mais um desses", "vendi bem hoje", "vendi dois servos", "vendi 2"]) {
    assert.deepEqual(routeSaleReport(message), { kind: "UNCLEAR" }, message);
  }
});

test("parabeniza e mostra a prévia de saída, sem passar pelo roteador de IA", async () => {
  const requests = [];
  const preview = { message: "x", structuredBlock: { kind: "manual_stock_output_preview" } };
  const answer = addAssistantConversationalCopy(await ask("vendi um 2C", {
    agentEnabled: false,
    semanticRouter: async () => assert.fail("não precisa do roteador"),
    manualStockOutputPreview: async (request) => { requests.push(request); return preview; },
  }));
  assert.deepEqual(requests, [{ quantity: 1, targetQuery: "2C", requestedIdentity: null }]);
  assert.equal(answer.structuredBlock.kind, "manual_stock_output_preview", "a baixa continua dependendo do botão");
  assert.equal(answer.leadText, "Parabéns pela venda! 🎉 Quer dar baixa no estoque? É só confirmar abaixo.");
});

test("sem código: parabeniza e pergunta; com o agente, não repete os parabéns", async () => {
  const asked = await ask("vendi mais um desses", { agentEnabled: false });
  assert.match(asked.message, /^Parabéns pela venda! 🎉 Me diga a quantidade e o código/);
  const agent = await ask("vendi mais um desses", { agentEnabled: true, agentRunner: async () => ({ message: "Parabéns! Foi o 2C?", toolsUsed: [] }) });
  assert.equal(agent.message, "Parabéns! Foi o 2C?");
});

test("outras prévias mantêm o texto de sempre", () => {
  assert.match(addAssistantConversationalCopy({ message: "x", structuredBlock: { kind: "manual_stock_output_preview" } }).leadText, /Preparei a prévia/);
});

test("consulta de saldo é uma frase curta, sem card de métricas", () => {
  assert.equal(getInventoryMinimumNote({ currentStock: 1, minimumStock: 4 }), " O mínimo é 4, então vale repor.");
  assert.equal(getInventoryMinimumNote({ currentStock: 9, minimumStock: 4 }), " O mínimo é 4, então está tudo certo.");
  assert.equal(getInventoryMinimumNote({ currentStock: 9, minimumStock: null }), "");
  const component = readFileSync(new URL("../components/assistant-structured-block.tsx", import.meta.url), "utf8");
  const block = component.slice(component.indexOf("function InventoryItemSummaryBlock("), component.indexOf("function ServoModelBreakdownTarget("));
  assert.doesNotMatch(block, /Estoque atual|Situação|<dl/);
  assert.match(block, /showParts \? <InventoryItemSummaryParts/);
});
