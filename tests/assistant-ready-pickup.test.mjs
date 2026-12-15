import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  createReadyPickupPreviewBlock,
  parseAssistantReadyPickupBlock,
  resolveReadyPickupBlock,
  selectReadyPickup,
} from "../lib/assistant-ready-pickup-block.ts";
import { createAssistantReadyPickupPreview } from "../lib/assistant-ready-pickup.ts";
import { parseAssistantAgentReadyPickupRequest, runAssistantAgent } from "../lib/ai/assistant-agent.ts";
import { isReadyPickupRequest } from "../lib/ai/assistant-agent-routing.ts";
import { answerAssistantQuestion } from "../lib/ai/assistant.ts";

const uuid = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const line = (id, code, quantity) => ({ supplierOrderItemId: uuid(id), code, descriptionSnapshot: `ITEM ${code}`,
  readyQuantity: quantity, pickedQuantity: 0, quantityToPickup: quantity });
const order = (id, number, lines) => ({ supplierOrderId: uuid(id), expectedUpdatedAt: "2026-12-15T12:00:00.000Z",
  expectedLineFingerprint: "a".repeat(32), negotiationNumber: number, orderDate: "2026-12-10", lines });
const preview = { orders: [
  order(1, "41361", [line(11, "2A", 3), line(12, "KT-18", 1)]),
  order(2, "41362", [line(21, "2A", 2)]),
] };
const request = (value = {}) => ({ orders: [], code: null, quantity: null, ...value });
const context = { userId: uuid(99), profileName: "Ana" };
const loadPreview = async () => ({ ok: true, preview });

test("seleção: tudo, por pedido, por item e quantidade", () => {
  assert.equal(selectReadyPickup(preview, request()).orders.length, 2);
  assert.deepEqual(selectReadyPickup(preview, request({ orders: ["41362"] })).orders.map((o) => o.negotiationNumber), ["41362"]);
  const kit = selectReadyPickup(preview, request({ code: "kt 18" }));
  assert.deepEqual([kit.kind, kit.line.code, kit.quantity], ["line", "KT-18", 1]);
  assert.equal(selectReadyPickup(preview, request({ orders: ["41361"], code: "2a", quantity: 2 })).quantity, 2);
});

test("seleção: nunca inventa; pede o pedido quando há dúvida", () => {
  const error = (value) => { const s = selectReadyPickup(preview, request(value)); assert.equal(s.kind, "error"); return s.message; };
  assert.match(error({ orders: ["99999"] }), /99999.*Prontos agora: Pedido 41361/);
  assert.match(error({ orders: ["41361", "99999"] }), /99999/, "um pedido errado barra a prévia inteira");
  assert.match(error({ code: "9Z" }), /não está pronto/);
  assert.match(error({ orders: ["41361"], code: "2A", quantity: 4 }), /Só há 3 unidades/);
  assert.match(error({ code: "2A" }), /mais de uma linha/);
  assert.match(selectReadyPickup({ orders: [] }, request()).message, /Nenhum item está pronto/);
});

test("prévia: monta o card oficial, sem gravar nada, e sobrevive à validação", async () => {
  const answer = await createAssistantReadyPickupPreview(request(), context, { loadPreview });
  const block = answer.structuredBlock;
  assert.equal(block.state, "pending");
  assert.match(block.message, /6 unidades de 2 Pedidos.*entram no estoque/);
  assert.deepEqual(parseAssistantReadyPickupBlock(JSON.parse(JSON.stringify(block))), block);
  const done = resolveReadyPickupBlock(block, "success", "Retirada concluída", "ok");
  assert.equal(done.idempotencyKey, null);
  assert.deepEqual(parseAssistantReadyPickupBlock(done), done);
});

test("prévia: um item usa a retirada individual existente, com a linha certa", async () => {
  let received;
  await createAssistantReadyPickupPreview(request({ code: "KT-18" }), context, { loadPreview,
    createLinePreview: async (...args) => { received = args; return { message: "ok" }; } });
  assert.deepEqual(received[0], { mode: "increment", catalogCode: "KT-18", requestedQuantity: 1, negotiationNumber: "41361" });
  assert.equal(received[1].selectedSupplierOrderItemId, uuid(12));
});

test("prévia: perfil sem nome e falha de leitura viram erro", async () => {
  const noName = await createAssistantReadyPickupPreview(request(), { ...context, profileName: " " }, { loadPreview });
  assert.equal(noName.structuredBlock.state, "error");
  const failed = await createAssistantReadyPickupPreview(request(), context, { loadPreview: async () => ({ ok: false, error: "Falhou." }) });
  assert.equal(failed.structuredBlock.state, "error");
});

test("bloco inválido é recusado", () => {
  const block = createReadyPickupPreviewBlock(preview.orders, [], uuid(5));
  assert.equal(parseAssistantReadyPickupBlock({ ...block, idempotencyKey: null }), null);
  assert.equal(parseAssistantReadyPickupBlock({ ...block, orders: [] }), null);
  assert.equal(parseAssistantReadyPickupBlock({ ...block, state: "success" }), null);
  const bad = structuredClone(block); bad.orders[0].lines[0].quantity = 0;
  assert.equal(parseAssistantReadyPickupBlock(bad), null);
});

test("argumentos da ferramenta preparar_retirada", () => {
  assert.deepEqual(parseAssistantAgentReadyPickupRequest({ pedidos: ["Pedido 41361", "41361"], codigo: "Cód. 2A", quantidade: 2 }),
    { ok: true, request: { kind: "READY_PICKUP", orders: ["41361"], code: "2A", quantity: 2 } });
  assert.equal(parseAssistantAgentReadyPickupRequest({ pedidos: [], codigo: null, quantidade: 2 }).ok, false);
  assert.equal(parseAssistantAgentReadyPickupRequest({ pedidos: [""], codigo: null, quantidade: null }).ok, false);
  assert.equal(parseAssistantAgentReadyPickupRequest({ pedidos: [], codigo: "2A", quantidade: 0 }).ok, false);
});

test("linguagem livre reconhece a retirada e deixa consultas e entradas manuais em paz", () => {
  for (const message of [
    "Retira tudo que tá pronto", "já peguei os da 41361", "dá entrada no estoque do que está pronto",
    "joga no estoque o que ficou pronto", "Busquei os prontos hoje", "quero retirar os itens prontos dos pedidos",
    "lança a retirada dos prontos", "retirei o pedido 41361", "marca os do pedido 41361 como retirados",
  ]) assert.equal(isReadyPickupRequest(message), true, message);
  for (const message of [
    "o que está pronto?", "quais itens estão prontos para retirar?", "Peguei 10 servos MBF-025 e 5 kits KT-18",
    "entrada de 2 kits prontos", "pedidos parcialmente retirados", "pedidos aguardando retirada", "busca o pedido 41361",
    "ainda não retirei o pedido 41361", "cancela o pedido 41361", "quanto falta retirar do pedido 41361",
  ]) assert.equal(isReadyPickupRequest(message), false, message);
});

const noReads = { consultar_estoque: async () => ({}), movimento_mensal: async () => ({}),
  historico_movimentacoes: async () => ({}), pedidos_fornecedor: async () => ({}), consulta_livre: async () => ({}) };

test("agente: a chamada preparar_retirada chega ao backend e encerra na prévia", async () => {
  const proposals = [];
  const result = await runAssistantAgent({
    message: "retira tudo que tá pronto", recentConversation: [], firstName: null, apiKey: "k", executors: noReads,
    proposer: async (value) => { proposals.push(value); return { ok: true, proposal: { card: "retirada" }, message: "Confira." }; },
    fetcher: async () => new Response(JSON.stringify({ status: "completed", output: [{ type: "function_call", call_id: "r1",
      name: "preparar_retirada", arguments: JSON.stringify({ pedidos: [], codigo: null, quantidade: null }) }] }), { status: 200 }),
  });
  assert.deepEqual(proposals, [{ kind: "READY_PICKUP", orders: [], code: null, quantity: null }]);
  assert.deepEqual(result.proposal, { card: "retirada" });
});

function ask(message, dependencies, lastSupplierOrderId = null) {
  return answerAssistantQuestion(message, null, lastSupplierOrderId, null, "Ana", uuid(99), "Ana",
    null, null, null, null, null, null, [], {}, dependencies);
}

test("Assistente: pedido livre vai ao agente; comando completo mantém a prévia direta", async () => {
  const seen = [];
  const dependencies = { agentEnabled: true,
    agentRunner: async (input) => { seen.push(input.message); return { message: "ok", toolsUsed: [] }; },
    supplierOrderPickupPreview: async () => ({ message: "direta" }),
    semanticRouter: async () => ({ status: "UNAVAILABLE" }) };
  for (const message of ["Retira tudo que tá pronto", "retirar tudo", "Retirar tudo que está pronto do pedido 41361",
    "dá entrada no estoque do que está pronto do pedido 41361"]) await ask(message, dependencies);
  assert.equal(seen.length, 4);
  const direct = await ask("Retire 2 unidades do código 2A do pedido 41361", dependencies);
  assert.equal(direct.message, "direta");
  assert.equal(seen.length, 4);
});

test("Assistente: erro da retirada volta ao agente como erro", async () => {
  let prepared;
  await ask("Retira tudo que tá pronto", { agentEnabled: true,
    agentProposalBuilder: async () => ({ message: "Nada pronto.", structuredBlock: { kind: "safisa_ready_pickup", state: "error" } }),
    agentRunner: async (input) => {
      prepared = await input.proposer({ kind: "READY_PICKUP", orders: [], code: null, quantity: null });
      return { message: "Nada pronto agora.", toolsUsed: [] };
    } });
  assert.deepEqual(prepared, { ok: false, erro: "Nada pronto." });
});

test("card: só o botão confirma, pela operação transacional existente", () => {
  const card = readFileSync(new URL("../components/assistant-ready-pickup.tsx", import.meta.url), "utf8");
  assert.match(card, /attempt\.submit\(confirmSafisaBulkPickup\)/);
  const builder = readFileSync(new URL("../lib/assistant-ready-pickup.ts", import.meta.url), "utf8");
  assert.doesNotMatch(builder, /confirmSafisaBulkPickup/);
});
