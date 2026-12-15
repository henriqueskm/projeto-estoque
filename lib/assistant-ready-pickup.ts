import "server-only";

import type { AssistantChatSuccess } from "@/lib/assistant-types";
import {
  createReadyPickupErrorBlock,
  createReadyPickupPreviewBlock,
  selectReadyPickup,
  type AssistantReadyPickupBlock,
  type ReadyPickupRequest,
} from "@/lib/assistant-ready-pickup-block";
import { createAssistantSupplierOrderPickupPreview } from "@/lib/assistant-supplier-order-pickup";
import { previewSafisaBulkPickup } from "@/lib/safisa-bulk-pickup-actions";

type Dependencies = {
  loadPreview?: typeof previewSafisaBulkPickup;
  createLinePreview?: typeof createAssistantSupplierOrderPickupPreview;
};

function respond(structuredBlock: AssistantReadyPickupBlock): AssistantChatSuccess {
  return {
    message: structuredBlock.message,
    structuredBlock,
    contextItemQuery: null,
    contextSupplierOrderId: null,
    contextSupplierOrderCatalogCode: null,
  };
}

// Read-only: builds the card from the official "ready to pick up" list.
export async function createAssistantReadyPickupPreview(
  request: ReadyPickupRequest,
  context: { userId: string; profileName: string | null },
  dependencies: Dependencies = {},
): Promise<AssistantChatSuccess> {
  if (!context.profileName?.trim()) {
    return respond(createReadyPickupErrorBlock("Seu perfil precisa ter o nome cadastrado para registrar uma retirada."));
  }
  const loaded = await (dependencies.loadPreview ?? previewSafisaBulkPickup)();
  if (!loaded.ok) return respond(createReadyPickupErrorBlock(loaded.error));

  const selection = selectReadyPickup(loaded.preview, request);
  if (selection.kind === "error") return respond(createReadyPickupErrorBlock(selection.message));
  if (selection.kind === "line") {
    return (dependencies.createLinePreview ?? createAssistantSupplierOrderPickupPreview)(
      { mode: "increment", catalogCode: selection.line.code, requestedQuantity: selection.quantity,
        negotiationNumber: selection.order.negotiationNumber },
      { ...context, lastSupplierOrderId: selection.order.supplierOrderId,
        selectedSupplierOrderItemId: selection.line.supplierOrderItemId },
    );
  }
  return respond(createReadyPickupPreviewBlock(selection.orders, request.orders, crypto.randomUUID()));
}
