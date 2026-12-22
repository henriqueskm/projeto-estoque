import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  isCatalogTarget,
  loadBundleMovements,
  loadStockFlowTargetsByIds,
  resolveStockFlowTargets,
  stockFlowIdentityKey,
  toStockFlowRpcLine,
} from "../lib/assistant-stock-flow-targets.ts";
import {
  loadManualStockOutputTargetsByIds,
  resolveManualStockOutputTargets,
} from "../lib/assistant-stock-output-data.ts";
import {
  createManualStockEntryProposalToken,
  verifyManualStockEntryProposalToken,
} from "../lib/ai/stock-entry-action-tokens.ts";
import {
  createManualStockOutputProposalToken,
  verifyManualStockOutputProposalToken,
} from "../lib/ai/manual-stock-output-action-token.ts";
import { parseAssistantStructuredBlock } from "../lib/assistant-types.ts";
import { answerAssistantQuestion } from "../lib/ai/assistant.ts";
import { routeManualStockEntryAction } from "../lib/ai/manual-stock-entry-routing.ts";

const uuid = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const [servo, kit, config, box, bundle, bundleCode, bundleAlias, batch] = [1, 2, 3, 4, 5, 6, 7, 8].map(uuid);

const catalog = (extra = {}) => ({
  items: [
    { id: servo, code: "1", description: "SERVO MBF-015", item_type: "SERVO", is_active: true },
    { id: kit, code: "KT-29", description: "KIT", item_type: "INSTALLATION_KIT", is_active: true },
  ],
  servo_models: [{ item_id: servo, model: "MBF-015" }],
  stock_balances: [{ item_id: servo, quantity: 4 }, { item_id: kit, quantity: 2 }],
  commercial_configurations: [{ id: config, description: "SERVO MBF-015 + KT-29", servo_id: servo, installation_kit_id: kit, is_active: true }],
  commercial_configuration_codes: [{ id: box, code: "1H", configuration_id: config, is_active: true }],
  configuration_stock_balances: [{ configuration_id: config, quantity: 7 }],
  commercial_bundles: [{ id: bundle, description: "Conjunto comercial 1HC", is_active: true }],
  commercial_bundle_codes: [{ id: bundleCode, bundle_id: bundle, code: "1HC", is_active: true }],
  bundle_stock_balances: [{ bundle_id: bundle, quantity: 3 }],
  commercial_bundle_components: [{ bundle_id: bundle, configuration_id: config, item_id: null }],
  ...extra,
});

// Minimal PostgREST look-alike over the tables above.
function fakeSupabase(tables) {
  return { from(name) {
    let rows = tables[name];
    assert.ok(rows, `tabela inesperada: ${name}`);
    const like = (pattern) => new RegExp(`^${pattern.split("%").map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join(".*")}$`, "i");
    const query = {
      select: () => query, order: () => query, limit: () => query, range: (from, to) => { rows = rows.slice(from, to + 1); return query; },
      eq: (key, value) => { rows = rows.filter((row) => row[key] === value); return query; },
      in: (key, values) => { rows = rows.filter((row) => values.includes(row[key])); return query; },
      ilike: (key, pattern) => { rows = rows.filter((row) => like(pattern).test(row[key])); return query; },
      then: (resolve) => resolve({ data: rows, error: null }),
    };
    return query;
  } };
}
const codesOf = async (query, identity = null, tables = catalog()) => {
  const { targets, failed } = await resolveStockFlowTargets(fakeSupabase(tables), query, identity);
  assert.equal(failed, false);
  return targets.map((target) => `${target.kind}:${target.displayCode}`);
};

test("print: \"1H completo\" e 1HC encontram o kit pronto", async () => {
  for (const message of ["De entrada em uma unidade do 1H completo.", "Dê entrada em 1 unidade do 1 H completo"]) {
    const route = routeManualStockEntryAction(message);
    assert.equal(route.kind, "ACTION", message);
    assert.equal(route.request.quantity, 1);
    assert.deepEqual(await codesOf(route.request.targetQuery), ["BUNDLE_CODE:1HC"], message);
  }
  for (const query of ["1HC", "1hc", "1 HC", "Cód. 1HC", "kit pronto 1HC"]) {
    assert.deepEqual(await codesOf(query), ["BUNDLE_CODE:1HC"], query);
  }
  assert.deepEqual(await codesOf("1HC", "COMMERCIAL_CODE"), ["BUNDLE_CODE:1HC"], "mesmo se o agente chamar de Caixa");
});

test("modelo + código: a Caixa, só se o modelo for o do servo dela", async () => {
  for (const query of ["MBF-015 1H", "MBF0151H", "mbf 015 1h"]) {
    assert.deepEqual(await codesOf(query), ["COMMERCIAL_CODE:1H"], query);
    assert.deepEqual(await codesOf(query, "ITEM"), ["COMMERCIAL_CODE:1H"], `${query}: mesmo pedido como item`);
  }
  assert.deepEqual(await codesOf("MBF-032 1H"), [], "modelo de outro servo não escolhe a Caixa");
});

test("a Caixa e o item continuam sendo eles mesmos", async () => {
  assert.deepEqual(await codesOf("1H"), ["COMMERCIAL_CODE:1H"]);
  assert.deepEqual(await codesOf("1H completa"), ["COMMERCIAL_CODE:1H"], "caixa completa");
  assert.deepEqual(await codesOf("KT-29"), ["ITEM:KT-29"]);
  assert.deepEqual(await codesOf("9Z completo"), []);
  assert.deepEqual(await codesOf("1H completo", null, catalog({ commercial_bundle_components: [] })), ["COMMERCIAL_CODE:1H"],
    "sem kit pronto, completo é a Caixa");
});

test("dois kits com a mesma Caixa: nunca escolhe sozinho", async () => {
  const other = uuid(50);
  assert.deepEqual(await codesOf("1H completo", null, catalog({
    commercial_bundles: [...catalog().commercial_bundles, { id: other, description: "Outro", is_active: true }],
    commercial_bundle_codes: [...catalog().commercial_bundle_codes, { id: uuid(51), bundle_id: other, code: "1HX", is_active: true }],
    commercial_bundle_components: [...catalog().commercial_bundle_components, { bundle_id: other, configuration_id: config }],
  })), []);
});

test("kit inativo não aparece; aliases compartilham o mesmo alvo", async () => {
  assert.deepEqual(await codesOf("1HC", null, catalog({ commercial_bundles: [{ id: bundle, description: "x", is_active: false }] })), []);
  const tables = catalog({ commercial_bundle_codes: [...catalog().commercial_bundle_codes, { id: bundleAlias, bundle_id: bundle, code: "1HD", is_active: true }] });
  const [first] = (await resolveStockFlowTargets(fakeSupabase(tables), "1HC", null)).targets;
  const [second] = (await resolveStockFlowTargets(fakeSupabase(tables), "1HD", null)).targets;
  assert.equal(stockFlowIdentityKey(first), stockFlowIdentityKey(second));
  assert.equal(isCatalogTarget(first), false);
});

test("saída: usa o saldo pronto do kit e nunca a montagem automática", async () => {
  const supabase = fakeSupabase(catalog());
  const [target] = (await resolveManualStockOutputTargets(supabase, "1HC", null)).targets;
  assert.deepEqual([target.currentStock, target.availableStock, target.autoAssemblyCapacity, target.servo], [3, 3, 0, null]);
  const mixed = await loadManualStockOutputTargetsByIds(supabase, [
    { kind: "BUNDLE_CODE", targetId: bundleCode }, { kind: "COMMERCIAL_CODE", targetId: box }]);
  assert.equal(mixed.failed, false);
  assert.equal(mixed.targets.size, 2);
  const missing = await loadStockFlowTargetsByIds(supabase, [{ kind: "BUNDLE_CODE", targetId: uuid(99) }]);
  assert.equal(missing.failed, true);
});

test("a confirmação envia cada tipo no formato do banco e lê o movimento do kit", async () => {
  assert.deepEqual(["ITEM", "COMMERCIAL_CODE", "BUNDLE_CODE"].map((kind) => toStockFlowRpcLine({ kind, targetId: box, quantity: 2 })), [
    { kind: "ITEM", item_id: box, quantity: 2 },
    { kind: "COMMERCIAL_CODE", commercial_code_id: box, quantity: 2 },
    { kind: "BUNDLE_CODE", bundle_code_id: box, quantity: 2 },
  ]);
  const movements = await loadBundleMovements(fakeSupabase({
    bundle_batch_lines: [{ batch_id: batch, bundle_code_id: bundleCode, bundle_id: bundle }],
    bundle_stock_movements: [{ batch_id: batch, bundle_id: bundle, quantity_change: 1, quantity_before: 0, quantity_after: 1, created_at: "2026-12-15T12:00:00Z" }],
  }), batch, [{ kind: "BUNDLE_CODE", targetId: bundleCode }]);
  assert.equal(movements.get(bundleCode).quantity_after, 1);
});

test("os tokens assinados aceitam kit pronto e recusam outros tipos", () => {
  const secret = "s".repeat(40);
  for (const [create, verify] of [
    [createManualStockEntryProposalToken, verifyManualStockEntryProposalToken],
    [createManualStockOutputProposalToken, verifyManualStockOutputProposalToken],
  ]) {
    const input = (kind) => ({ userId: uuid(90), idempotencyKey: uuid(91), lines: [{ kind, targetId: bundleCode, quantity: 1 }] });
    const signed = create(input("BUNDLE_CODE"), secret);
    const verified = verify(signed.token, secret, uuid(90));
    assert.equal(verified.ok, true);
    assert.equal(verified.payload.lines[0].kind, "BUNDLE_CODE");
    assert.equal(create(input("BUNDLE"), secret), null);
  }
});

test("a prévia com kit pronto passa na validação da tela", () => {
  const target = { kind: "BUNDLE_CODE", targetId: bundleCode, configurationId: null, displayCode: "1HC", aliases: ["1HC"],
    typeLabel: "Kit pronto", description: "Conjunto comercial 1HC", detail: null, currentStock: 3 };
  const base = { state: "pending", message: "m", proposalToken: "aa.bb", expiresAt: "2026-12-15T12:00:00.000Z",
    totalQuantity: 1, cancelLabel: "Cancelar", regeneratePrompt: "r" };
  const entry = parseAssistantStructuredBlock({ ...base, kind: "manual_stock_entry_preview", action: "manual_stock_entry",
    title: "t", confirmLabel: "Confirmar entrada", lines: [{ target, entryQuantity: 1, estimatedStockAfter: 4 }] });
  assert.equal(entry?.lines[0].target.kind, "BUNDLE_CODE");
  const output = parseAssistantStructuredBlock({ ...base, kind: "manual_stock_output_preview", action: "manual_stock_output",
    title: "t", confirmLabel: "Confirmar saída", totalAutoAssemblyQuantity: 0,
    lines: [{ target: { ...target, availableStock: 3, autoAssemblyCapacity: 0, servo: null, installationKit: null },
      outputQuantity: 1, estimatedStockAfter: 2, autoAssembledQuantity: 0 }] });
  assert.equal(output?.lines[0].target.kind, "BUNDLE_CODE");
});

const notFound = { message: "Não encontrei.", structuredBlock: { kind: "manual_stock_entry_result", outcome: "error", title: "Item não encontrado" } };
const ask = (message, dependencies) => answerAssistantQuestion(message, null, null, null, "Ana", uuid(90), "Ana",
  null, null, null, null, null, null, [], {}, dependencies);

test("código não encontrado passa pelo agente antes de virar erro", async () => {
  const seen = [];
  const dependencies = { agentEnabled: true, manualStockEntryPreview: async () => notFound,
    agentRunner: async (input) => { seen.push(input.message); return { message: "Você quis dizer 1HC?", toolsUsed: [] }; } };
  const answer = await ask("Dê entrada em 1 unidade do 1HZ", dependencies);
  assert.equal(answer.message, "Você quis dizer 1HC?");
  assert.equal(seen.length, 1);
  const failed = await ask("Dê entrada em 1 unidade do 1HZ", { ...dependencies, agentRunner: async () => { throw new Error("x"); } });
  assert.equal(failed.message, "Não encontrei.", "agente fora do ar: erro original");
  const off = await ask("Dê entrada em 1 unidade do 1HZ", { ...dependencies, agentEnabled: false });
  assert.equal(off.message, "Não encontrei.");
});

test("prévia encontrada não chama o agente", async () => {
  const answer = await ask("Dê entrada em 1 unidade do 1HC", { agentEnabled: true,
    manualStockEntryPreview: async () => ({ message: "Prévia", structuredBlock: { kind: "manual_stock_entry_preview" } }),
    agentRunner: async () => assert.fail("não deveria chamar") });
  assert.equal(answer.message, "Prévia");
});

test("montagem e estoque mínimo continuam sem kit pronto", () => {
  for (const file of ["assistant-minimum-stock.ts", "assistant-configuration-assembly-data.ts"]) {
    assert.doesNotMatch(readFileSync(new URL(`../lib/${file}`, import.meta.url), "utf8"), /assistant-stock-flow-targets/);
  }
});
