import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  aggregateMonthlyMovement,
  buildAgentMonthlyTargets,
  buildAgentStockRows,
  compactAgentSearch,
  filterAgentStockRows,
  prevalidateAgentFreeQuery,
  saoPauloMonthKey,
  saoPauloMonthStartIso,
} from "../lib/assistant-agent-data.ts";
import {
  AssistantAgentError,
  assistantAgentTools,
  assistantReadViewCatalog,
  parseAssistantAgentProposalRequest,
  buildAssistantAgentInstructions,
  defaultAssistantAgentModel,
  resolveAssistantAgentModel,
  runAssistantAgent,
} from "../lib/ai/assistant-agent.ts";
import { assistantAgentAnswerIntent, isAgentFollowUp, isOpenAnalysisQuestion } from "../lib/ai/assistant-agent-routing.ts";
import { parseAssistantSemanticResult, semanticRouterSchema } from "../lib/ai/assistant-semantic-router.ts";
import { answerAssistantQuestion } from "../lib/ai/assistant.ts";

const inventory = {
  summary: {},
  physicalCatalogCount: 3,
  configurationCatalogCount: 1,
  physicalItems: [
    { id: "servo-1", code: "2", description: "SERVO MBF-025", itemType: "SERVO", typeLabel: "Servo", model: "MBF-025",
      minimumStock: 4, looseQuantity: 3, mountedQuantity: 5, totalQuantity: 8, state: "LOW", compatibleKitImages: [] },
    { id: "kit-1", code: "KT-18", description: "KIT INSTALAÇÃO 18", itemType: "INSTALLATION_KIT", typeLabel: "Kit de instalação", model: null,
      minimumStock: 2, looseQuantity: 6, mountedQuantity: 5, totalQuantity: 11, state: "AVAILABLE", compatibleKitImages: [] },
    { id: "rep-1", code: "R-9", description: "REPARO X", itemType: "REPAIR_KIT", typeLabel: "Kit de reparo", model: null,
      minimumStock: 3, looseQuantity: 0, mountedQuantity: 0, totalQuantity: 0, state: "ZERO", compatibleKitImages: [] },
  ],
  configurations: [{
    id: "cfg-1", codes: ["2A", "2D"], aliases: [], description: "SERVO MBF-025 + KT-18", hasImage: false, isActive: true,
    servo: { id: "servo-1", code: "2", description: "SERVO MBF-025", model: "MBF-025", isActive: true, looseQuantity: 3 },
    installationKit: { id: "kit-1", code: "KT-18", description: "KIT", isActive: true, looseQuantity: 6 },
    assembledQuantity: 5, minimumStock: 10, state: "LOW", hasAliases: true,
  }],
  bundles: [],
};

test("estoque do agente mostra saldo, mínimo e situação, com filtros por texto, tipo e situação", () => {
  const rows = buildAgentStockRows(inventory);
  const all = filterAgentStockRows(rows, { texto: null, tipo: null, situacao: "TODOS", limite: 50 });
  assert.equal(all.total_encontrado, 4);
  const box = all.itens.find((row) => row.codigo === "2A");
  assert.deepEqual([box.outros_codigos, box.estoque, box.minimo], [["2D"], 5, 10]);
  assert.match(box.detalhe, /Servo 2 \+ Kit KT-18/);

  const byModel = filterAgentStockRows(rows, { texto: "mbf 025".replace(" ", "-"), tipo: null, situacao: "TODOS", limite: 50 });
  assert.deepEqual(byModel.itens.map((row) => row.codigo).sort(), ["2", "2A"]);
  const low = filterAgentStockRows(rows, { texto: null, tipo: null, situacao: "BAIXO_OU_ZERADO", limite: 50 });
  assert.deepEqual(low.itens.map((row) => row.codigo).sort(), ["2", "2A", "R-9"]);
  const zero = filterAgentStockRows(rows, { texto: null, tipo: "REPAIR_KIT", situacao: "ZERADO", limite: 1 });
  assert.deepEqual([zero.total_encontrado, zero.itens[0].codigo], [1, "R-9"]);
});

test("meses em São Paulo: virada do mês usa o fuso de -03:00", () => {
  assert.equal(saoPauloMonthKey(new Date("2026-12-01T02:59:00Z")), "2026-11");
  assert.equal(saoPauloMonthKey(new Date("2026-12-01T03:00:00Z")), "2026-12");
  assert.equal(saoPauloMonthStartIso("2026-09"), "2026-09-01T03:00:00.000Z");
});

test("saída mensal: média só de meses completos, sem reversões e sem montagem", () => {
  const now = new Date("2026-12-14T15:00:00Z");
  const batch = (id, movementType, occurredAt, reversedBatchId = null) => ({ id, movementType, occurredAt, reversedBatchId });
  const result = aggregateMonthlyMovement({
    direction: "OUTBOUND",
    months: 3,
    now,
    batches: [
      batch("b-sep", "OUTBOUND", "2026-09-10T12:00:00Z"),
      batch("b-oct", "OUTBOUND", "2026-10-05T12:00:00Z"),
      batch("b-nov", "OUTBOUND", "2026-11-20T12:00:00Z"),
      batch("b-nov-reverted", "OUTBOUND", "2026-11-21T12:00:00Z"),
      batch("rev", "REVERSAL", "2026-11-22T12:00:00Z", "b-nov-reverted"),
      batch("b-dec", "OUTBOUND", "2026-12-02T12:00:00Z"),
      batch("b-aug-too-old", "OUTBOUND", "2026-08-30T12:00:00Z"),
      batch("assembly", "ASSEMBLY", "2026-11-01T12:00:00Z"),
    ],
    lines: [
      { batchId: "b-sep", target: { kind: "CONFIGURATION", id: "cfg-1" }, quantity: 3 },
      { batchId: "b-oct", target: { kind: "CONFIGURATION", id: "cfg-1" }, quantity: 6 },
      { batchId: "b-nov", target: { kind: "CONFIGURATION", id: "cfg-1" }, quantity: 3 },
      { batchId: "b-nov-reverted", target: { kind: "CONFIGURATION", id: "cfg-1" }, quantity: 50 },
      { batchId: "b-dec", target: { kind: "CONFIGURATION", id: "cfg-1" }, quantity: 2 },
      { batchId: "b-aug-too-old", target: { kind: "CONFIGURATION", id: "cfg-1" }, quantity: 99 },
      { batchId: "assembly", target: { kind: "ITEM", id: "servo-1" }, quantity: 7 },
      { batchId: "b-nov", target: { kind: "ITEM", id: "rep-1" }, quantity: 1 },
    ],
    targets: buildAgentMonthlyTargets(inventory),
    texto: null,
    limite: 10,
  });

  assert.deepEqual(result.meses_completos, ["2026-09", "2026-10", "2026-11"]);
  assert.equal(result.mes_atual_parcial, "2026-12");
  const box = result.itens[0];
  assert.equal(box.codigo, "2A");
  assert.deepEqual(box.por_mes, { "2026-09": 3, "2026-10": 6, "2026-11": 3, "2026-12": 2 });
  assert.equal(box.total_meses_completos, 12);
  assert.equal(box.media_mensal_meses_completos, 4);
  assert.equal(box.mes_atual_parcial, 2);
  assert.deepEqual([box.estoque_atual, box.minimo], [5, 10]);
  assert.equal(result.itens.some((row) => row.codigo === "2"), false, "montagem nunca conta como saída");
  assert.deepEqual(result.total_por_mes, { "2026-09": 3, "2026-10": 6, "2026-11": 4, "2026-12": 2 });
  assert.equal("target" in box, false);

  const filtered = aggregateMonthlyMovement({ ...{
    direction: "OUTBOUND", months: 3, now, batches: [batch("b-nov", "OUTBOUND", "2026-11-20T12:00:00Z")],
    lines: [
      { batchId: "b-nov", target: { kind: "CONFIGURATION", id: "cfg-1" }, quantity: 3 },
      { batchId: "b-nov", target: { kind: "ITEM", id: "rep-1" }, quantity: 1 },
    ],
    targets: buildAgentMonthlyTargets(inventory), limite: 10,
  }, texto: "reparo" });
  assert.deepEqual(filtered.itens.map((row) => row.codigo), ["R-9"]);
});

test("perguntas abertas sobre números vão para o agente; operações e consultas simples não", () => {
  for (const message of [
    "Quais mínimos você acha que eu deveria ajustar conforme o que está saindo no mês?",
    "qual a média de saída por mês do 2A",
    "Me dá uma média mensal das vendas",
    "o estoque do 2A dura quantos dias?",
    "compara as saídas desse mês com o mês passado",
    "o que você recomenda repor primeiro?",
  ]) assert.equal(isOpenAnalysisQuestion(message), true, message);
  for (const message of ["Quanto tem do 2A?", "Baixa 2 do 1B", "oi", "Mostra a foto do 2A"]) {
    assert.equal(isOpenAnalysisQuestion(message), false, message);
  }
});

test("roteador semântico aceita ANALYSIS", () => {
  assert.deepEqual(parseAssistantSemanticResult({ intent: "ANALYSIS" }), { intent: "ANALYSIS" });
  assert.equal(parseAssistantSemanticResult({ intent: "ANALYSIS", extra: 1 }), null);
  assert.ok(JSON.stringify(semanticRouterSchema).includes('"ANALYSIS"'));
});

function responsesFetcher(outputs, requests) {
  return async (url, options) => {
    assert.equal(url, "https://api.openai.com/v1/responses");
    requests.push(JSON.parse(options.body));
    const next = outputs.shift();
    if (typeof next === "number") return new Response("{}", { status: next });
    return new Response(JSON.stringify({ status: "completed", output: next, usage: { input_tokens: 10, output_tokens: 5 } }));
  };
}

test("agente usa gpt-6.1-terra, consulta ferramentas e devolve a resposta final", async () => {
  delete process.env.OPENAI_ASSISTANT_AGENT_MODEL;
  assert.equal(resolveAssistantAgentModel(), "gpt-6.1-terra");
  assert.equal(defaultAssistantAgentModel, "gpt-6.1-terra");
  const requests = [];
  const progress = [];
  const executorCalls = [];
  const result = await runAssistantAgent({
    message: "Quais mínimos devo ajustar?",
    recentConversation: [{ role: "user", content: "oi" }, { role: "assistant", content: "Olá!" }],
    firstName: "Henrique",
    now: new Date("2026-12-14T15:00:00Z"),
    apiKey: "test-key",
    onProgress: (event) => progress.push(event.label),
    executors: {
      consultar_estoque: async (args) => { executorCalls.push(["estoque", args]); return { itens: [{ codigo: "2A", minimo: 10 }] }; },
      movimento_mensal: async (args) => { executorCalls.push(["mensal", args]); return { itens: [{ codigo: "2A", media_mensal_meses_completos: 4 }] }; },
      historico_movimentacoes: async () => { throw new Error("não deveria ser chamado"); },
      pedidos_fornecedor: async () => { throw new Error("não deveria ser chamado"); },
    },
    fetcher: responsesFetcher([
      [
        { type: "reasoning", id: "rs_1", encrypted_content: "x" },
        { type: "function_call", call_id: "c1", name: "consultar_estoque", arguments: JSON.stringify({ texto: null, tipo: null, situacao: "TODOS", limite: 300 }) },
        { type: "function_call", call_id: "c2", name: "movimento_mensal", arguments: JSON.stringify({ direcao: "SAIDA", meses: 3, texto: null, limite: 300 }) },
      ],
      [{ type: "message", role: "assistant", content: [{ type: "output_text", text: "Sugiro baixar o mínimo do Cód. 2A de 10 para 4." }] }],
    ], requests),
  });

  assert.equal(result.message, "Sugiro baixar o mínimo do Cód. 2A de 10 para 4.");
  assert.deepEqual(result.toolsUsed, ["consultar_estoque", "movimento_mensal"]);
  assert.deepEqual(progress, ["Entendendo a pergunta", "Consultando o estoque", "Calculando entradas e saídas por mês", "Analisando os dados"]);
  assert.deepEqual(executorCalls.map(([name]) => name), ["estoque", "mensal"]);
  assert.equal(requests.length, 2);
  const [first, second] = requests;
  assert.equal(first.model, "gpt-6.1-terra");
  assert.equal(first.store, false);
  assert.deepEqual(first.tools.map((tool) => tool.name), assistantAgentTools.map((tool) => tool.name));
  assert.ok(first.tools.every((tool) => tool.strict === true));
  assert.deepEqual(first.input.map((entry) => entry.role), ["user", "assistant", "user"]);
  assert.match(first.instructions, /14 de dezembro de 2026/);
  assert.match(first.instructions, /Nunca invente/);
  const outputs = second.input.filter((entry) => entry.type === "function_call_output");
  assert.deepEqual(outputs.map((entry) => entry.call_id), ["c1", "c2"]);
  assert.match(outputs[0].output, /"codigo":"2A"/);
  assert.ok(second.input.some((entry) => entry.type === "reasoning"), "raciocínio volta para o modelo");
});

test("agente: ferramenta que falha vira mensagem para o modelo, nunca dado inventado", async () => {
  const requests = [];
  const result = await runAssistantAgent({
    message: "Quem deu mais saídas?",
    recentConversation: [],
    firstName: null,
    apiKey: "test-key",
    executors: {
      consultar_estoque: async () => ({}),
      movimento_mensal: async () => ({}),
      historico_movimentacoes: async () => { throw new Error("db down"); },
      pedidos_fornecedor: async () => ({}),
    },
    fetcher: responsesFetcher([
      [
        { type: "function_call", call_id: "h1", name: "historico_movimentacoes", arguments: "{}" },
        { type: "function_call", call_id: "x1", name: "apagar_tudo", arguments: "{}" },
      ],
      [{ type: "message", role: "assistant", content: [{ type: "output_text", text: "Não consegui consultar o histórico agora." }] }],
    ], requests),
  });
  assert.equal(result.message, "Não consegui consultar o histórico agora.");
  const outputs = requests[1].input.filter((entry) => entry.type === "function_call_output");
  assert.match(outputs[0].output, /Não foi possível consultar agora/);
  assert.doesNotMatch(outputs[0].output, /db down/);
  assert.match(outputs[1].output, /Ferramenta inexistente/);
  assert.deepEqual(result.toolsUsed, ["historico_movimentacoes"]);
});

test("agente: limite de rodadas força resposta e erros do provedor viram códigos claros", async () => {
  const requests = [];
  const loop = [{ type: "function_call", call_id: "c", name: "consultar_estoque", arguments: "{}" }];
  const final = [{ type: "message", role: "assistant", content: [{ type: "output_text", text: "Resumo final." }] }];
  const result = await runAssistantAgent({
    message: "analisa tudo", recentConversation: [], firstName: null, apiKey: "k",
    executors: { consultar_estoque: async () => ({}), movimento_mensal: async () => ({}), historico_movimentacoes: async () => ({}), pedidos_fornecedor: async () => ({}) },
    fetcher: responsesFetcher([loop, loop, loop, loop, loop, final], requests),
  });
  assert.equal(result.message, "Resumo final.");
  assert.equal(requests.at(-1).tool_choice, "none");

  await assert.rejects(
    runAssistantAgent({ message: "x", recentConversation: [], firstName: null, apiKey: "k", fetcher: responsesFetcher([429], []) }),
    (error) => error instanceof AssistantAgentError && error.code === "RATE_LIMIT",
  );
  await assert.rejects(
    runAssistantAgent({ message: "x", recentConversation: [], firstName: null, apiKey: "k", fetcher: responsesFetcher([404], []) }),
    (error) => error instanceof AssistantAgentError && error.code === "CONFIGURATION",
  );
});

test("instruções do agente: só leitura, sem inventar números e sem detalhes internos", () => {
  const instructions = buildAssistantAgentInstructions(new Date("2026-12-14T15:00:00Z"), null);
  assert.match(instructions, /nunca altera o estoque nem pedidos sozinho/i);
  assert.match(instructions, /só o usuário confirma/i);
  assert.match(instructions, /Montagem e desmontagem são internas/);
  assert.match(instructions, /Não mencione ferramentas/);
});

const emptyContext = {
  topic: "GENERAL", itemQuery: null, itemReferenceKind: null, supplierOrderId: null,
  supplierOrderCatalogCode: null, lastIntent: null, suggestedFollowUp: null,
  statisticsPeriod: null, statisticsIntent: null, statisticsCode: null,
};

function ask(message, dependencies) {
  return answerAssistantQuestion(
    message, null, null, null, "Henrique", "test-user", "Henrique Klein",
    null, null, null, null, null, null, [], emptyContext, dependencies,
  );
}

test("Assistente envia perguntas abertas ao agente antes do roteador", async () => {
  const agentCalls = [];
  let routerCalls = 0;
  const answer = await ask("Quais mínimos você acha que eu deveria ajustar conforme o que está saindo no mês?", {
    agentEnabled: true,
    agentRunner: async (input) => { agentCalls.push(input.message); return { message: "Análise pronta.", toolsUsed: [] }; },
    semanticRouter: async () => { routerCalls += 1; throw new Error("não deveria rotear"); },
  });
  assert.equal(answer.message, "Análise pronta.");
  assert.equal(agentCalls.length, 1);
  assert.equal(routerCalls, 0);
});

test("Assistente envia ANALYSIS do roteador ao agente e respeita o agente desligado", async () => {
  const router = async () => ({ status: "ROUTED", result: { intent: "ANALYSIS" }, model: "fake" });
  const answer = await ask("Quem mexeu mais no estoque essa semana?", {
    agentEnabled: true,
    semanticRouter: router,
    agentRunner: async () => ({ message: "Foi a Ana.", toolsUsed: ["historico_movimentacoes"] }),
  });
  assert.equal(answer.message, "Foi a Ana.");

  let agentCalls = 0;
  await ask("Quais mínimos você acha que eu deveria ajustar?", {
    agentEnabled: false,
    agentRunner: async () => { agentCalls += 1; return { message: "x", toolsUsed: [] }; },
    semanticRouter: async () => ({ status: "ROUTED", result: { intent: "CLARIFY", reason: "MISSING_TARGET" }, model: "fake" }),
  }).catch(() => null);
  assert.equal(agentCalls, 0, "agente desligado nunca é chamado");
});

test("operação de estoque nunca vai para o agente, mesmo com palavras de análise", async () => {
  let agentCalls = 0;
  await ask("Devo dar baixa 2 do 1B", {
    agentEnabled: true,
    agentRunner: async () => { agentCalls += 1; return { message: "x", toolsUsed: [] }; },
    semanticRouter: async () => ({ status: "FALLBACK", reason: "CONFIGURATION", providerErrorCategory: null, model: "fake" }),
    manualStockOutputPreview: async () => ({ message: "Prévia de saída." }),
    manualStockOutputBatchPreview: async () => ({ message: "Prévia de saída." }),
  }).catch(() => null);
  assert.equal(agentCalls, 0);
});

const migrationSql = readFileSync(
  new URL("../supabase/migrations/20261214201228_assistant_read_only_query.sql", import.meta.url), "utf8",
).replace(/\r\n/g, "\n");

test("migration da consulta livre: só leitura, RLS do usuário e nada fora do assistant_read", () => {
  const views = [...migrationSql.matchAll(/create view assistant_read\.(\w+) with \(security_invoker = true\)/g)].map((match) => match[1]);
  const allViews = [...migrationSql.matchAll(/create view assistant_read\.(\w+)/g)].map((match) => match[1]);
  assert.equal(views.length, 13);
  assert.deepEqual(views, allViews, "toda view usa security_invoker");
  assert.match(migrationSql, /create or replace function public\.assistant_read_query\(p_sql text\)\nreturns jsonb\nlanguage plpgsql\nstable\nsecurity invoker\nset search_path = assistant_read, pg_catalog/);
  assert.match(migrationSql, /revoke all on function public\.assistant_read_query\(text\) from public, anon;/);
  assert.match(migrationSql, /grant execute on function public\.assistant_read_query\(text\) to authenticated;/);
  assert.match(migrationSql, /revoke all on schema assistant_read from public, anon;/);
  assert.match(migrationSql, /profile\.id = \(select auth\.uid\(\)\) and profile\.is_active/);
  assert.match(migrationSql, /limit 201/);
  assert.doesNotMatch(migrationSql, /security definer/i);
  assert.doesNotMatch(migrationSql, /\b(alter|drop) (table|function|policy)\b/i, "não altera nada existente");
  for (const view of views) assert.match(assistantReadViewCatalog, new RegExp(`- (?:.*; )?${view}\\(`), `catálogo descreve ${view}`);
});

test("consulta livre: pré-validação simples; o banco faz a validação real", () => {
  assert.equal(prevalidateAgentFreeQuery("  select codigo from itens; "), "select codigo from itens");
  assert.equal(prevalidateAgentFreeQuery("WITH x as (select 1) select * from x"), "WITH x as (select 1) select * from x");
  assert.equal(prevalidateAgentFreeQuery("delete from itens"), null);
  assert.equal(prevalidateAgentFreeQuery(""), null);
  assert.equal(prevalidateAgentFreeQuery(`select ${"1,".repeat(4000)}1`), null);
  const tool = assistantAgentTools.find((entry) => entry.name === "consulta_livre");
  assert.ok(tool, "ferramenta consulta_livre existe");
  assert.deepEqual(tool.parameters.required, ["sql"]);
  assert.match(tool.description, /saidas_e_entradas/);
});

test("agente usa a consulta livre e recebe o erro do SQL para corrigir", async () => {
  const requests = [];
  const sqls = [];
  const result = await runAssistantAgent({
    message: "Quem deu mais saídas em novembro?", recentConversation: [], firstName: null, apiKey: "k",
    executors: {
      consultar_estoque: async () => ({}), movimento_mensal: async () => ({}),
      historico_movimentacoes: async () => ({}), pedidos_fornecedor: async () => ({}),
      consulta_livre: async (args) => {
        sqls.push(args.sql);
        return sqls.length === 1 ? { erro: "column \"user\" does not exist" } : { linhas: [{ usuario: "Ana", qtd: 90 }] };
      },
    },
    fetcher: responsesFetcher([
      [{ type: "function_call", call_id: "q1", name: "consulta_livre", arguments: JSON.stringify({ sql: "select user from operacoes" }) }],
      [{ type: "function_call", call_id: "q2", name: "consulta_livre", arguments: JSON.stringify({ sql: "select usuario, sum(quantidade) qtd from saidas_e_entradas where mes = '2026-11' group by usuario" }) }],
      [{ type: "message", role: "assistant", content: [{ type: "output_text", text: "A Ana, com 90 saídas." }] }],
    ], requests),
  });
  assert.equal(result.message, "A Ana, com 90 saídas.");
  assert.equal(sqls.length, 2);
  const firstOutput = requests[1].input.find((entry) => entry.type === "function_call_output");
  assert.match(firstOutput.output, /does not exist/);
});

function streamingFetcher(rounds, requests) {
  return async (url, options) => {
    assert.equal(url, "https://api.openai.com/v1/responses");
    const body = JSON.parse(options.body);
    requests.push(body);
    assert.equal(body.stream, true);
    const { deltas = [], output } = rounds.shift();
    const events = [
      ...deltas.map((delta) => ({ type: "response.output_text.delta", delta })),
      { type: "response.completed", response: { status: "completed", output } },
    ];
    // Split the SSE text in odd places to exercise the buffering.
    const text = events.map((event) => `event: ${event.type}\r\ndata: ${JSON.stringify(event)}\r\n\r\n`).join("");
    const encoder = new TextEncoder();
    return new Response(new ReadableStream({
      start(controller) {
        for (let index = 0; index < text.length; index += 37) controller.enqueue(encoder.encode(text.slice(index, index + 37)));
        controller.close();
      },
    }), { headers: { "Content-Type": "text/event-stream" } });
  };
}

test("etapas ao vivo: pensando → consultando → escrevendo, com o texto em pedaços", async () => {
  const requests = [];
  const events = [];
  const deltas = [];
  const result = await runAssistantAgent({
    message: "Quanto sai por mês?", recentConversation: [], firstName: null, apiKey: "k",
    executors: {
      consultar_estoque: async () => ({}), movimento_mensal: async () => ({ total: 3 }),
      historico_movimentacoes: async () => ({}), pedidos_fornecedor: async () => ({}), consulta_livre: async () => ({}),
    },
    onProgress: (progress) => events.push(`${progress.kind}:${progress.label}`),
    onTextDelta: (text) => deltas.push(text),
    fetcher: streamingFetcher([
      {
        deltas: ["Vou ", "olhar"],
        output: [
          { type: "message", role: "assistant", content: [{ type: "output_text", text: "Vou olhar" }] },
          { type: "function_call", call_id: "c1", name: "movimento_mensal", arguments: JSON.stringify({ direcao: "SAIDA", meses: 3, texto: null, limite: 10 }) },
        ],
      },
      {
        deltas: ["Saem ", "3 por mês", "."],
        output: [{ type: "message", role: "assistant", content: [{ type: "output_text", text: "Saem 3 por mês." }] }],
      },
    ], requests),
  });
  assert.equal(result.message, "Saem 3 por mês.");
  assert.deepEqual(deltas, ["Vou ", "olhar", "Saem ", "3 por mês", "."]);
  assert.deepEqual(events, [
    "THINKING:Entendendo a pergunta",
    "WRITING:Escrevendo a resposta",
    "TEXT_RESET:Analisando os dados",
    "TOOL:Calculando entradas e saídas por mês",
    "THINKING:Analisando os dados",
    "WRITING:Escrevendo a resposta",
  ]);
  assert.equal(requests.length, 2);
});

test("stream da tela: lê etapas, texto acumulado e o resultado final", async () => {
  const { encodeAssistantChatStreamEvent, readAssistantChatStream } = await import("../lib/assistant-chat-stream.ts");
  const chunks = [
    { type: "step", label: "Entendendo a pergunta" },
    { type: "delta", text: "Olá" },
    { type: "reset", label: "Analisando os dados" },
    { type: "delta", text: "Saem " },
    { type: "delta", text: "3." },
    { type: "result", status: 200, data: { message: "Saem 3." } },
  ].map((event) => encodeAssistantChatStreamEvent(event));
  const joined = new Uint8Array(chunks.reduce((total, chunk) => total + chunk.length, 0));
  let offset = 0;
  for (const chunk of chunks) { joined.set(chunk, offset); offset += chunk.length; }
  const body = new ReadableStream({
    start(controller) {
      for (let index = 0; index < joined.length; index += 7) controller.enqueue(joined.slice(index, index + 7));
      controller.close();
    },
  });
  const steps = [];
  const texts = [];
  const result = await readAssistantChatStream(body, { onStep: (label) => steps.push(label), onText: (text) => texts.push(text) });
  assert.deepEqual(steps, ["Entendendo a pergunta", "Analisando os dados"]);
  assert.deepEqual(texts, ["Olá", "", "Saem ", "Saem 3."]);
  assert.deepEqual(result, { status: 200, data: { message: "Saem 3." } });
});

test("rota do chat envia etapas em NDJSON só quando o cliente pede", () => {
  const route = readFileSync(new URL("../app/api/assistant/chat/route.ts", import.meta.url), "utf8");
  assert.match(route, /request\.headers\.get\("accept"\)\?\.includes\(assistantChatStreamContentType\)/);
  assert.match(route, /agentProgress:/);
  assert.match(route, /agentTextDelta:/);
  assert.match(route, /send\(\{ type: "result", status: 200, data: result \}\)/);
  const home = readFileSync(new URL("../components/assistant-home.tsx", import.meta.url), "utf8");
  assert.match(home, /Accept: `\$\{assistantChatStreamContentType\}, application\/json`/);
  assert.match(home, /<AssistantLiveProgress steps=\{liveSteps\} text=\{liveText\} \/>/);
});

const noReads = {
  consultar_estoque: async () => ({}), movimento_mensal: async () => ({}),
  historico_movimentacoes: async () => ({}), pedidos_fornecedor: async () => ({}), consulta_livre: async () => ({}),
};

test("proposta: validação dos argumentos do preparar_operacao", () => {
  assert.deepEqual(parseAssistantAgentProposalRequest({
    tipo: "SAIDA",
    linhas: [{ codigo: "Cód. 2A", quantidade: 2, alvo: "CAIXA_COMPLETA" }, { codigo: "KT-18", quantidade: 1, alvo: "NAO_INFORMADO" }],
  }), { ok: true, request: { kind: "OUTBOUND", lines: [
    { code: "2A", quantity: 2, target: "COMMERCIAL_CODE" }, { code: "KT-18", quantity: 1, target: null },
  ] } });
  assert.equal(parseAssistantAgentProposalRequest({ tipo: "APAGAR", linhas: [] }).ok, false);
  assert.equal(parseAssistantAgentProposalRequest({ tipo: "ENTRADA", linhas: [] }).ok, false);
  assert.equal(parseAssistantAgentProposalRequest({ tipo: "ENTRADA", linhas: [{ codigo: "2", quantidade: 0, alvo: "ITEM" }] }).ok, false);
  assert.equal(parseAssistantAgentProposalRequest({ tipo: "ENTRADA", linhas: [{ codigo: "2", quantidade: 1.5, alvo: "ITEM" }] }).ok, false);
  assert.equal(parseAssistantAgentProposalRequest({
    tipo: "MONTAGEM", linhas: [{ codigo: "2A", quantidade: 1, alvo: "CAIXA_COMPLETA" }, { codigo: "2B", quantidade: 1, alvo: "CAIXA_COMPLETA" }],
  }).ok, false, "montagem: uma Caixa por prévia");
  assert.equal(parseAssistantAgentProposalRequest({
    tipo: "ENTRADA", linhas: Array.from({ length: 31 }, () => ({ codigo: "2", quantidade: 1, alvo: "ITEM" })),
  }).ok, false);
});

test("proposta: erro de código volta ao modelo; prévia válida encerra e vira o card", async () => {
  const requests = [];
  const proposals = [];
  const progress = [];
  const result = await runAssistantAgent({
    message: "Dá entrada nesses que você listou", recentConversation: [], firstName: null, apiKey: "k",
    executors: noReads,
    onProgress: (event) => progress.push(event.label),
    proposer: async (request) => {
      proposals.push(request);
      return proposals.length === 1
        ? { ok: false, erro: "Não encontrei um item ativo com o código 1HH." }
        : { ok: true, proposal: { card: "entrada" }, message: "Confira a entrada." };
    },
    fetcher: responsesFetcher([
      [{ type: "function_call", call_id: "p1", name: "preparar_operacao", arguments: JSON.stringify({ tipo: "ENTRADA", linhas: [{ codigo: "1HH", quantidade: 18, alvo: "CAIXA_COMPLETA" }] }) }],
      [{ type: "function_call", call_id: "p2", name: "preparar_operacao", arguments: JSON.stringify({ tipo: "ENTRADA", linhas: [{ codigo: "1H", quantidade: 18, alvo: "CAIXA_COMPLETA" }, { codigo: "9A", quantidade: 12, alvo: "CAIXA_COMPLETA" }] }) }],
      [{ type: "message", role: "assistant", content: [{ type: "output_text", text: "não deveria chegar aqui" }] }],
    ], requests),
  });
  assert.deepEqual(result.proposal, { card: "entrada" });
  assert.equal(result.message, "Confira a entrada.");
  assert.equal(requests.length, 2, "parou na prévia válida");
  assert.ok(requests[0].tools.some((tool) => tool.name === "preparar_operacao"));
  const firstOutput = requests[1].input.find((entry) => entry.type === "function_call_output");
  assert.match(firstOutput.output, /1HH/);
  assert.deepEqual(proposals[1].lines.map((line) => line.code), ["1H", "9A"]);
  assert.ok(progress.includes("Preparando a prévia"));
});

test("sem proposer o agente nem recebe a ferramenta de operação", async () => {
  const requests = [];
  await runAssistantAgent({
    message: "oi", recentConversation: [], firstName: null, apiKey: "k", executors: noReads,
    fetcher: responsesFetcher([[{ type: "message", role: "assistant", content: [{ type: "output_text", text: "Olá" }] }]], requests),
  });
  assert.ok(!requests[0].tools.some((tool) => tool.name === "preparar_operacao"));
});

test("Assistente: CLARIFY tenta o agente, que devolve o card da prévia do backend", async () => {
  const built = [];
  const previewCard = { message: "Prévia de entrada", structuredBlock: { kind: "manual_stock_entry_preview" } };
  const answer = await ask("Dá entrada nesses que você recomendou", {
    agentEnabled: true,
    semanticRouter: async () => ({ status: "ROUTED", result: { intent: "CLARIFY", reason: "UNSAFE_REFERENCE" }, model: "fake" }),
    agentProposalBuilder: async (request) => { built.push(request); return previewCard; },
    agentRunner: async (input) => {
      const prepared = await input.proposer({ kind: "INBOUND", lines: [{ code: "1H", quantity: 18, target: "COMMERCIAL_CODE" }] });
      assert.equal(prepared.ok, true);
      return { message: prepared.message, toolsUsed: [], proposal: prepared.proposal };
    },
  });
  assert.equal(answer.structuredBlock?.kind, "manual_stock_entry_preview");
  assert.equal(built.length, 1);
});

test("Assistente: card de erro da prévia volta ao agente como erro", async () => {
  let prepared;
  await ask("Dá saída daqueles", {
    agentEnabled: true,
    semanticRouter: async () => ({ status: "ROUTED", result: { intent: "CLARIFY", reason: "UNSAFE_REFERENCE" }, model: "fake" }),
    agentProposalBuilder: async () => ({
      message: "Não encontrei um item ativo com o código X.",
      structuredBlock: { kind: "manual_stock_output_result", outcome: "error" },
    }),
    agentRunner: async (input) => {
      prepared = await input.proposer({ kind: "OUTBOUND", lines: [{ code: "X", quantity: 1, target: null }] });
      return { message: "Qual código?", toolsUsed: [] };
    },
  });
  assert.deepEqual(prepared, { ok: false, erro: "Não encontrei um item ativo com o código X." });
});

test("Assistente: CLARIFY volta à pergunta antiga se o agente falhar", async () => {
  const answer = await ask("Dá entrada nesses", {
    agentEnabled: true,
    semanticRouter: async () => ({ status: "ROUTED", result: { intent: "CLARIFY", reason: "MISSING_TARGET" }, model: "fake" }),
    agentRunner: async () => { throw new Error("falhou"); },
  });
  assert.equal(answer.message, "Qual código ou modelo você deseja usar?");
});

test("busca do agente ignora espaços, hífens e zeros à esquerda", () => {
  const rows = buildAgentStockRows(inventory);
  for (const texto of ["MBF 025", "mbf025", "mbf 25", "MBF-25"]) {
    const found = filterAgentStockRows(rows, { texto, tipo: null, situacao: "TODOS", limite: 50 });
    assert.deepEqual(found.itens.map((row) => row.codigo).sort(), ["2", "2A"], texto);
  }
  assert.equal(compactAgentSearch("KT-18"), "kt18");
  assert.equal(compactAgentSearch("Cód. 10"), "cod10", "número sozinho mantém o zero");
});

test("consulta rápida sem resultado é refeita pelo agente (ex.: \"quantos MC 040 sem kit tenho\")", async () => {
  const notFound = {
    message: "Não encontrei o código “MC 040 SEM KIT” no catálogo.",
    structuredBlock: { kind: "inventory_item_summary", status: "NOT_FOUND", results: [] },
  };
  const agentMessages = [];
  const answer = await ask("quantos MC 040 sem kit tenho", {
    agentEnabled: true,
    semanticRouter: async () => ({ status: "ROUTED", result: { intent: "QUERY", query: { kind: "ITEM_STOCK", queryCode: "MC 040 SEM KIT" } }, model: "fake" }),
    inventorySummaryReader: async () => notFound,
    inventoryMultiSummaryReader: async () => notFound,
    servoModelInventoryReader: async () => null,
    itemLookupReader: async () => notFound,
    agentRunner: async (input) => { agentMessages.push(input.message); return { message: "Você tem **6** MC-040 sem kit.", toolsUsed: ["consultar_estoque"] }; },
  });
  assert.equal(answer.message, "Você tem **6** MC-040 sem kit.");
  assert.deepEqual(agentMessages, ["quantos MC 040 sem kit tenho"]);
});

test("se o agente falhar ou estiver desligado, o \"não encontrado\" original continua", async () => {
  const notFound = { message: "Não encontrei.", structuredBlock: { kind: "inventory_multi_item_summary", entries: [{ status: "FOUND" }, { status: "NOT_FOUND" }] } };
  const deps = {
    semanticRouter: async () => ({ status: "ROUTED", result: { intent: "QUERY", query: { kind: "ITEM_STOCK", queryCode: "XYZ" } }, model: "fake" }),
    inventorySummaryReader: async () => notFound, inventoryMultiSummaryReader: async () => notFound,
    servoModelInventoryReader: async () => null, itemLookupReader: async () => notFound,
  };
  let calls = 0;
  const failed = await ask("quantos MC 040 sem kit tenho", { ...deps, agentEnabled: true, agentRunner: async () => { calls += 1; throw new Error("x"); } });
  const off = await ask("quantos MC 040 sem kit tenho", { ...deps, agentEnabled: false, agentRunner: async () => { calls += 10; return { message: "não", toolsUsed: [] }; } });
  assert.equal(failed.message, "Não encontrei esse modelo de servo no catálogo atual.");
  assert.equal(off.message, "Não encontrei esse modelo de servo no catálogo atual.");
  assert.ok(calls <= 1);
});

test("continuação: depois de uma resposta do agente, perguntas curtas voltam para ele", () => {
  for (const message of [
    "e o 2A?", "E no mês passado?", "desses, qual vende mais?", "Por quê?", "e quanto aos kits?",
    "só os servos", "qual deles está zerado?", "mas e o MBF-025?", "e se eu comprar 10?", "Explica melhor",
    "coloca isso numa tabela",
  ]) assert.equal(isAgentFollowUp(message, assistantAgentAnswerIntent), true, message);
  for (const message of [
    "quantos 2A eu tenho?", "estoque do KT-18", "dá baixa 2 desses", "e dá saída em 3 do 2A",
    "mostra a foto do 2A",
  ]) assert.equal(isAgentFollowUp(message, assistantAgentAnswerIntent), false, message);
  assert.equal(isAgentFollowUp("e o 2A?", "inventory_item_summary"), false, "só depois de resposta do agente");
  assert.equal(isAgentFollowUp("e o 2A?", null), false);
});

test("continuação: resposta do agente marca o contexto e a próxima pergunta curta vai ao agente", async () => {
  const first = await ask("Quais mínimos você acha que eu deveria ajustar?", {
    agentEnabled: true,
    agentRunner: async () => ({ message: "Ajuste o 2A e o 1B.", toolsUsed: [] }),
  });
  assert.equal(first.contextLastIntent, assistantAgentAnswerIntent);

  const calls = [];
  let routerCalls = 0;
  const answer = await answerAssistantQuestion(
    "e o 2C?", null, null, null, "Henrique", "test-user", "Henrique Klein",
    null, null, null, null, null, null,
    [{ role: "user", content: "Quais mínimos você acha que eu deveria ajustar?" }, { role: "assistant", content: first.message }],
    { ...emptyContext, lastIntent: first.contextLastIntent },
    {
      agentEnabled: true,
      agentRunner: async (input) => { calls.push(input); return { message: "O 2C está ok.", toolsUsed: [] }; },
      semanticRouter: async () => { routerCalls += 1; throw new Error("não deveria rotear"); },
    },
  );
  assert.equal(answer.message, "O 2C está ok.");
  assert.equal(routerCalls, 0);
  assert.equal(calls[0].recentConversation.length, 2, "o agente recebe a conversa anterior");
});
