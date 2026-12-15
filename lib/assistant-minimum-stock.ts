import "server-only";

import {
  changeConfigurationMinimumStock,
  changeItemMinimumStock,
} from "@/app/(authenticated)/estoque/actions";
import type {
  AssistantChatSuccess,
  AssistantMinimumStockConfirmationResult,
  AssistantMinimumStockLine,
  AssistantMinimumStockPreviewBlock,
  AssistantMinimumStockResultBlock,
  AssistantMinimumStockResultLine,
  AssistantStockEntryTarget,
} from "@/lib/assistant-types";
import {
  createMinimumStockProposalToken,
  minimumStockProposalMaxLines,
  verifyMinimumStockProposalToken,
  type MinimumStockProposalLine,
} from "@/lib/ai/minimum-stock-action-token";
import {
  loadManualStockEntryTargetsByIds,
  resolveManualStockEntryTargets,
} from "@/lib/assistant-stock-entry-data";
import { createClient } from "@/lib/supabase/server";

type SupabaseClient = Awaited<ReturnType<typeof createClient>>;

export type MinimumStockLineRequest = {
  targetQuery: string;
  minimumStock: number;
  requestedIdentity: "ITEM" | "COMMERCIAL_CODE" | null;
};

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const noContext = { contextSupplierOrderId: null, contextSupplierOrderCatalogCode: null } as const;

function errorBlock(
  title: string,
  message: string,
  outcome: AssistantMinimumStockResultBlock["outcome"] = "error",
): AssistantMinimumStockResultBlock {
  return { kind: "minimum_stock_result", action: "minimum_stock", outcome, title, message, lines: [], actions: [] };
}

function answer(block: AssistantMinimumStockResultBlock): AssistantChatSuccess {
  return { message: block.message, structuredBlock: block, ...noContext };
}

function confirmation(block: AssistantMinimumStockResultBlock): AssistantMinimumStockConfirmationResult {
  return { block, ...noContext };
}

function plural(count: number, singular: string, pluralWord: string) {
  return `${count} ${count === 1 ? singular : pluralWord}`;
}

function describeTarget(target: AssistantStockEntryTarget) {
  const code = target.aliases.length ? target.aliases.join(" / ") : target.displayCode;
  return `Cód. ${code} (${target.typeLabel})`;
}

function targetKey(target: AssistantStockEntryTarget) {
  return target.kind === "COMMERCIAL_CODE" ? `CONFIGURATION:${target.configurationId}` : `ITEM:${target.targetId}`;
}

async function loadMinimums(supabase: SupabaseClient, itemIds: string[], configurationIds: string[]) {
  const [items, configurations] = await Promise.all([
    itemIds.length
      ? supabase.from("items").select("id, minimum_stock").in("id", itemIds)
      : Promise.resolve({ data: [], error: null }),
    configurationIds.length
      ? supabase.from("commercial_configurations").select("id, minimum_stock").in("id", configurationIds)
      : Promise.resolve({ data: [], error: null }),
  ]);
  if (items.error || configurations.error) return null;
  const minimums = new Map<string, number>();
  for (const row of (items.data ?? []) as Array<{ id: string; minimum_stock: number }>) {
    minimums.set(`ITEM:${row.id}`, row.minimum_stock);
  }
  for (const row of (configurations.data ?? []) as Array<{ id: string; minimum_stock: number }>) {
    minimums.set(`CONFIGURATION:${row.id}`, row.minimum_stock);
  }
  return minimums;
}

function toLine(target: AssistantStockEntryTarget, minimumBefore: number, minimumAfter: number): AssistantMinimumStockLine {
  return {
    kind: target.kind === "COMMERCIAL_CODE" ? "CONFIGURATION" : "ITEM",
    targetId: target.kind === "COMMERCIAL_CODE" ? target.configurationId! : target.targetId,
    displayCode: target.displayCode,
    aliases: target.aliases.slice(0, 10),
    typeLabel: target.typeLabel,
    description: target.description.slice(0, 300),
    currentStock: target.currentStock,
    minimumBefore,
    minimumAfter,
  };
}

function profileIsIncomplete(context: { userId: string; profileName: string | null }) {
  return !uuidPattern.test(context.userId) || !context.profileName?.trim();
}

// Builds the preview card. Every error is returned as a result card with
// outcome "error"; the agent reads the message and fixes the request or asks.
export async function createAssistantMinimumStockPreview(
  requests: MinimumStockLineRequest[],
  context: { userId: string; profileName: string | null },
): Promise<AssistantChatSuccess> {
  if (profileIsIncomplete(context)) {
    return answer(errorBlock("Perfil incompleto", "Seu perfil precisa ter um nome cadastrado antes de alterar o estoque mínimo."));
  }
  if (!requests.length || requests.length > minimumStockProposalMaxLines) {
    return answer(errorBlock("Lista inválida", `Informe de 1 a ${minimumStockProposalMaxLines} itens por prévia.`));
  }
  const supabase = await createClient();
  const resolved = await Promise.all(requests.map((request) =>
    resolveManualStockEntryTargets(supabase, request.targetQuery, request.requestedIdentity)));
  if (resolved.some((result) => result.failed)) {
    return answer(errorBlock("Consulta indisponível", "Não foi possível localizar os itens agora. Nenhum mínimo foi alterado."));
  }

  const chosen = new Map<string, { target: AssistantStockEntryTarget; minimumStock: number }>();
  for (let index = 0; index < requests.length; index += 1) {
    const request = requests[index];
    const targets = resolved[index].targets;
    if (!targets.length) {
      return answer(errorBlock("Item não encontrado", `Não encontrei ${request.targetQuery} no catálogo. Nenhum mínimo foi alterado.`));
    }
    if (targets.length > 1) {
      return answer(errorBlock("Mais de uma opção",
        `${request.targetQuery} corresponde a: ${targets.slice(0, 6).map(describeTarget).join("; ")}. ` +
        "Informe qual deles deve receber o novo mínimo (use o código exato ou o alvo ITEM/CAIXA_COMPLETA)."));
    }
    const target = targets[0];
    const key = targetKey(target);
    const previous = chosen.get(key);
    if (previous && previous.minimumStock !== request.minimumStock) {
      return answer(errorBlock("Valores conflitantes",
        `${describeTarget(target)} apareceu com mínimos diferentes (${previous.minimumStock} e ${request.minimumStock}). Informe um só valor.`));
    }
    chosen.set(key, { target, minimumStock: request.minimumStock });
  }

  const entries = Array.from(chosen.values());
  const minimums = await loadMinimums(
    supabase,
    entries.filter(({ target }) => target.kind === "ITEM").map(({ target }) => target.targetId),
    entries.filter(({ target }) => target.kind === "COMMERCIAL_CODE").map(({ target }) => target.configurationId!),
  );
  if (!minimums) {
    return answer(errorBlock("Consulta indisponível", "Não foi possível ler o estoque mínimo atual. Nenhum mínimo foi alterado."));
  }

  const lines: AssistantMinimumStockLine[] = [];
  const unchanged: string[] = [];
  for (const { target, minimumStock } of entries) {
    const key = targetKey(target);
    const before = minimums.get(key);
    if (before === undefined) {
      return answer(errorBlock("Item indisponível", `${describeTarget(target)} não está mais disponível. Nenhum mínimo foi alterado.`));
    }
    if (before === minimumStock) {
      unchanged.push(`Cód. ${target.displayCode}`);
      continue;
    }
    lines.push(toLine(target, before, minimumStock));
  }
  if (!lines.length) {
    return answer(errorBlock("Nada para alterar",
      `${unchanged.join(", ")} já ${unchanged.length === 1 ? "está" : "estão"} com esse estoque mínimo. Nenhum mínimo foi alterado.`));
  }

  const tokenLines: MinimumStockProposalLine[] = lines.map((line) => {
    const target = entries.find(({ target: candidate }) => targetKey(candidate) === `${line.kind}:${line.targetId}`)!.target;
    return { kind: line.kind, targetId: line.targetId, codeId: target.targetId, minimumStock: line.minimumAfter };
  });
  const signed = createMinimumStockProposalToken(
    { userId: context.userId, lines: tokenLines },
    process.env.ASSISTANT_ACTION_SIGNING_SECRET?.trim() ?? "",
  );
  if (!signed) return answer(errorBlock("Ação indisponível", "A confirmação operacional da Assistente ainda não está configurada."));

  const block: AssistantMinimumStockPreviewBlock = {
    kind: "minimum_stock_preview",
    action: "minimum_stock",
    state: "pending",
    title: lines.length === 1 ? "Confirmar estoque mínimo" : "Confirmar estoques mínimos",
    message: unchanged.length
      ? `Confira o novo mínimo. ${unchanged.join(", ")} já ${unchanged.length === 1 ? "estava" : "estavam"} com esse valor e ficou fora da prévia.`
      : "Confira o novo mínimo antes de confirmar. O estoque não muda, só o alerta de reposição.",
    proposalToken: signed.token,
    expiresAt: new Date(signed.payload.expiresAt * 1000).toISOString(),
    lines,
    confirmLabel: "Confirmar mínimo",
    cancelLabel: "Cancelar",
    regeneratePrompt: `Ajuste o estoque mínimo:\n${lines.map((line) => `Cód. ${line.displayCode}: mínimo ${line.minimumAfter}`).join("\n")}`,
  };
  return {
    message: block.message,
    structuredBlock: block,
    contextItemQuery: lines.length === 1 ? lines[0].displayCode : null,
    contextItemReferenceKind: lines.length === 1 ? "CATALOG_CODE" : null,
    ...noContext,
  };
}

export async function confirmAssistantMinimumStock(
  proposalToken: string,
): Promise<AssistantMinimumStockConfirmationResult> {
  const supabase = await createClient();
  const { data: claims } = await supabase.auth.getClaims();
  const userId = claims?.claims?.sub;
  if (!userId) return confirmation(errorBlock("Sessão expirada", "Entre novamente para confirmar o estoque mínimo."));
  const { data: profile } = await supabase.from("profiles").select("name").eq("id", userId).eq("is_active", true).maybeSingle();
  if (!profile || typeof profile.name !== "string" || !profile.name.trim()) {
    return confirmation(errorBlock("Perfil incompleto", "Seu perfil precisa ter um nome cadastrado antes de alterar o estoque mínimo."));
  }
  const verified = verifyMinimumStockProposalToken(
    proposalToken, process.env.ASSISTANT_ACTION_SIGNING_SECRET?.trim() ?? "", userId,
  );
  if (!verified.ok) {
    const expired = verified.reason === "expired";
    return confirmation(errorBlock(
      expired ? "Prévia expirada" : "Confirmação inválida",
      expired ? "Gere uma nova prévia com os valores atuais." : "A confirmação não é válida para esta ação.",
      expired ? "expired" : "error",
    ));
  }

  const payload = verified.payload;
  const loaded = await loadManualStockEntryTargetsByIds(supabase, payload.lines.map((line) => ({
    kind: line.kind === "CONFIGURATION" ? "COMMERCIAL_CODE" as const : "ITEM" as const,
    targetId: line.codeId,
  })));
  if (loaded.failed) {
    return confirmation(errorBlock("Item indisponível", "Algum item mudou ou não está mais disponível. Gere uma nova prévia."));
  }

  const results: AssistantMinimumStockResultLine[] = [];
  for (const line of payload.lines) {
    const target = loaded.targets.get(`${line.kind === "CONFIGURATION" ? "COMMERCIAL_CODE" : "ITEM"}:${line.codeId}`);
    if (!target || (line.kind === "CONFIGURATION" && target.configurationId !== line.targetId)) {
      return confirmation(errorBlock("Item indisponível", "Algum item mudou ou não está mais disponível. Gere uma nova prévia."));
    }
    const operation = line.kind === "ITEM"
      ? await changeItemMinimumStock({ item_id: line.targetId, minimum_stock: line.minimumStock })
      : await changeConfigurationMinimumStock({ configuration_id: line.targetId, minimum_stock: line.minimumStock });
    if (!operation.ok) {
      results.push({ ...toLine(target, 0, line.minimumStock), status: "failed", error: operation.error.slice(0, 300) });
      continue;
    }
    results.push({
      ...toLine(target, operation.receipt.previousMinimumStock, operation.receipt.newMinimumStock),
      status: operation.receipt.changeApplied ? "changed" : "unchanged",
      error: null,
    });
  }

  const failed = results.filter((line) => line.status === "failed").length;
  const done = results.length - failed;
  const outcome: AssistantMinimumStockResultBlock["outcome"] = failed === 0 ? "success" : done === 0 ? "error" : "partial";
  const single = results.length === 1 ? results[0] : null;
  return confirmation({
    kind: "minimum_stock_result",
    action: "minimum_stock",
    outcome,
    title: outcome === "success"
      ? (single ? "Estoque mínimo atualizado" : "Estoques mínimos atualizados")
      : outcome === "partial" ? "Alguns mínimos não foram alterados" : "Estoque mínimo não alterado",
    message: outcome === "success"
      ? (single
        ? `O mínimo do Cód. ${single.displayCode} agora é ${single.minimumAfter}.`
        : `${plural(done, "mínimo foi atualizado", "mínimos foram atualizados")}.`)
      : outcome === "partial"
        ? `${plural(done, "mínimo foi atualizado", "mínimos foram atualizados")} e ${plural(failed, "falhou", "falharam")}. Confira as linhas abaixo.`
        : results[0]?.error ?? "Não foi possível alterar o estoque mínimo agora.",
    lines: results,
    actions: [
      single && single.status !== "failed"
        ? { kind: "link", label: "Abrir no Estoque",
          href: single.kind === "ITEM" ? `/estoque?item=${single.targetId}` : `/estoque?configuration=${single.targetId}` }
        : { kind: "link", label: "Abrir Estoque", href: "/estoque" },
    ],
  });
}
