import type { AssistantMinimumStockConfirmationResult } from "@/lib/assistant-types";
import { handleStockEntryActionRequest } from "@/lib/ai/stock-entry-http-contract";

export function addMinimumStockRefreshWarningToResult(result: AssistantMinimumStockConfirmationResult) {
  if (result.block.outcome !== "success" && result.block.outcome !== "partial") return result;
  return { ...result, block: { ...result.block, refreshWarning: true,
    message: `${result.block.message} Atualize a página para conferir os dados mais recentes.` } };
}

export async function handleMinimumStockPost(
  request: Request,
  dependencies: {
    confirm: (token: string) => Promise<AssistantMinimumStockConfirmationResult>;
    revalidate: () => void | Promise<void>;
  },
) {
  return handleStockEntryActionRequest(request, {
    ...dependencies,
    isSuccess: (result) => result.block.outcome === "success" || result.block.outcome === "partial",
    addRefreshWarning: addMinimumStockRefreshWarningToResult,
    fallback: (): AssistantMinimumStockConfirmationResult => ({
      block: {
        kind: "minimum_stock_result", action: "minimum_stock", outcome: "error",
        title: "Resultado não confirmado",
        message: "Não foi possível confirmar o estoque mínimo. Confira o Estoque antes de tentar novamente.",
        lines: [], actions: [],
      },
      contextSupplierOrderId: null, contextSupplierOrderCatalogCode: null,
    }),
  });
}
