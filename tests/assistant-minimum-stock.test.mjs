import assert from "node:assert/strict";
import test from "node:test";

import {
  createMinimumStockProposalToken,
  verifyMinimumStockProposalToken,
} from "../lib/ai/minimum-stock-action-token.ts";
import { handleMinimumStockPost } from "../lib/ai/minimum-stock-action-http.ts";
import { parseAssistantAgentProposalRequest } from "../lib/ai/assistant-agent.ts";
import { expireStockEntryPreview } from "../lib/ai/assistant-action-persistence.ts";
import { getOperationalConfirmationGuard } from "../lib/ai/assistant-confirmation-guard.ts";
import { parseAssistantStructuredBlock } from "../lib/assistant-types.ts";

const secret = "local-test-secret-with-at-least-thirty-two-characters";
const userId = "11111111-1111-4111-8111-111111111111";
const itemId = "22222222-2222-4222-8222-222222222222";
const configurationId = "33333333-3333-4333-8333-333333333333";
const codeId = "44444444-4444-4444-8444-444444444444";
const now = new Date("2026-12-14T12:00:00.000Z");

const lines = [
  { kind: "ITEM", targetId: itemId, codeId: itemId, minimumStock: 4 },
  { kind: "CONFIGURATION", targetId: configurationId, codeId, minimumStock: 0 },
];

test("token de mínimo: assina, verifica e recusa usuário, prazo e adulteração", () => {
  const signed = createMinimumStockProposalToken({ userId, lines }, secret, now);
  assert.ok(signed);
  const ok = verifyMinimumStockProposalToken(signed.token, secret, userId, now);
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.payload.lines, lines);
  assert.equal(verifyMinimumStockProposalToken(signed.token, secret, "55555555-5555-4555-8555-555555555555", now).reason, "user_mismatch");
  assert.equal(verifyMinimumStockProposalToken(signed.token, secret, userId, new Date(now.getTime() + 11 * 60_000)).reason, "expired");
  const [body, sig] = signed.token.split(".");
  assert.equal(verifyMinimumStockProposalToken(`${body}x.${sig}`, secret, userId, now).reason, "invalid");
  assert.equal(createMinimumStockProposalToken({ userId, lines }, "curto", now), null);
});

test("token de mínimo: recusa linhas inválidas ou repetidas", () => {
  const bad = [
    [{ ...lines[0], minimumStock: -1 }],
    [{ ...lines[0], codeId }],
    [lines[0], lines[0]],
    [],
    Array.from({ length: 31 }, () => lines[0]),
  ];
  for (const candidate of bad) assert.equal(createMinimumStockProposalToken({ userId, lines: candidate }, secret, now), null);
});

test("agente: MINIMO aceita zero e várias linhas; outros tipos continuam exigindo 1+", () => {
  const parsed = parseAssistantAgentProposalRequest({ tipo: "MINIMO", linhas: [
    { codigo: "Cód. 2A", quantidade: 5, alvo: "NAO_INFORMADO" },
    { codigo: "KT-18", quantidade: 0, alvo: "ITEM" },
  ] });
  assert.deepEqual(parsed, { ok: true, request: { kind: "MINIMUM", lines: [
    { code: "2A", quantity: 5, target: null },
    { code: "KT-18", quantity: 0, target: "ITEM" },
  ] } });
  assert.equal(parseAssistantAgentProposalRequest({ tipo: "ENTRADA", linhas: [{ codigo: "2", quantidade: 0, alvo: "ITEM" }] }).ok, false);
  assert.equal(parseAssistantAgentProposalRequest({ tipo: "MINIMO", linhas: [{ codigo: "2", quantidade: -1, alvo: "ITEM" }] }).ok, false);
});

const previewLine = { kind: "ITEM", targetId: itemId, displayCode: "KT-18", aliases: [], typeLabel: "Kit de instalação",
  description: "KIT KT-18", currentStock: 3, minimumBefore: 2, minimumAfter: 5 };

function preview() {
  const signed = createMinimumStockProposalToken({ userId, lines: [lines[0]] }, secret, now);
  return { kind: "minimum_stock_preview", action: "minimum_stock", state: "pending", title: "Confirmar estoque mínimo",
    message: "Confira.", proposalToken: signed.token, expiresAt: now.toISOString(), lines: [previewLine],
    confirmLabel: "Confirmar mínimo", cancelLabel: "Cancelar", regeneratePrompt: "Ajuste o estoque mínimo do KT-18 para 5." };
}

test("bloco de prévia e resultado: parser aceita o formato e expira ao restaurar", () => {
  const parsed = parseAssistantStructuredBlock(preview());
  assert.equal(parsed?.kind, "minimum_stock_preview");
  assert.equal(parseAssistantStructuredBlock({ ...preview(), lines: [] }), null);
  assert.equal(parseAssistantStructuredBlock({ ...preview(), lines: [{ ...previewLine, minimumAfter: -1 }] }), null);
  const expired = expireStockEntryPreview(parsed);
  assert.equal(expired.state, "expired");
  assert.equal(expired.proposalToken, null);
  assert.equal(parseAssistantStructuredBlock(expired)?.state, "expired");

  const result = parseAssistantStructuredBlock({ kind: "minimum_stock_result", action: "minimum_stock", outcome: "partial",
    title: "Alguns mínimos não foram alterados", message: "1 mínimo foi atualizado e 1 falhou.",
    lines: [{ ...previewLine, status: "changed", error: null },
      { ...previewLine, targetId: configurationId, kind: "CONFIGURATION", status: "failed", error: "Sem permissão." }],
    actions: [{ kind: "link", label: "Abrir Estoque", href: "/estoque" }] });
  assert.equal(result?.kind, "minimum_stock_result");
  assert.equal(result.lines[1].status, "failed");
  assert.equal(parseAssistantStructuredBlock({ ...result, outcome: "talvez" }), null);
});

test("digitar 'sim' com a prévia de mínimo aberta pede para usar o botão", () => {
  const message = getOperationalConfirmationGuard("minimum_stock_preview", {
    supplierOrderFinalization: false, configurationDisassembly: true, configurationAssembly: false,
    stockEntry: false, manualStockOutput: false, supplierOrderPickup: false,
  });
  assert.match(message, /botão/);
});

function postRequest(body, headers = {}) {
  return new Request("https://nk.test/api/assistant/actions/minimum-stock", {
    method: "POST", body: JSON.stringify(body),
    headers: { "content-type": "application/json", origin: "https://nk.test", "sec-fetch-site": "same-origin", ...headers },
  });
}

test("rota de confirmação: valida origem e corpo, e revalida só em sucesso", async () => {
  const token = preview().proposalToken;
  let revalidated = 0;
  const success = { block: { kind: "minimum_stock_result", action: "minimum_stock", outcome: "success", title: "Ok",
    message: "Feito.", lines: [], actions: [] }, contextSupplierOrderId: null, contextSupplierOrderCatalogCode: null };
  const deps = { confirm: async (received) => { assert.equal(received, token); return success; },
    revalidate: () => { revalidated += 1; } };
  assert.equal((await handleMinimumStockPost(postRequest({ proposalToken: token }, { origin: "https://evil.test" }), deps)).status, 403);
  assert.equal((await handleMinimumStockPost(postRequest({ proposalToken: token, extra: 1 }), deps)).status, 400);
  const response = await handleMinimumStockPost(postRequest({ proposalToken: token }), deps);
  assert.equal(response.status, 200);
  assert.equal(revalidated, 1);
  const failing = await handleMinimumStockPost(postRequest({ proposalToken: token }),
    { confirm: async () => { throw new Error("db"); }, revalidate: () => { revalidated += 1; } });
  assert.equal(failing.status, 503);
  assert.equal((await failing.json()).block.outcome, "error");
  assert.equal(revalidated, 1);
});
