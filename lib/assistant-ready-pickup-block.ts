import { bulkPickupLimits, isBulkPickupUuid, type BulkPickupPreview } from "@/lib/safisa-bulk-pickup";

// Preview card for picking up what the supplier already has ready. Confirming
// registers the pickup and the stock entry together, in one database operation.
// The database checks each order version and the idempotency key, so a card kept
// open (or restored) can never apply old quantities nor apply twice.
export type AssistantReadyPickupLine = {
  supplierOrderItemId: string;
  code: string;
  description: string;
  quantity: number;
};

export type AssistantReadyPickupOrder = {
  supplierOrderId: string;
  negotiationNumber: string;
  expectedUpdatedAt: string;
  expectedLineFingerprint: string;
  lines: AssistantReadyPickupLine[];
};

export type AssistantReadyPickupBlock = {
  kind: "safisa_ready_pickup";
  state: "pending" | "success" | "cancelled" | "expired" | "error";
  title: string;
  message: string;
  orders: AssistantReadyPickupOrder[];
  idempotencyKey: string | null;
  regeneratePrompt: string;
};

const states = ["pending", "success", "cancelled", "expired", "error"];

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isText(value: unknown, limit: number): value is string {
  return typeof value === "string" && value.trim().length > 0 && value.length <= limit;
}

export function parseAssistantReadyPickupBlock(value: unknown): AssistantReadyPickupBlock | null {
  if (!isRecord(value) || value.kind !== "safisa_ready_pickup" || !states.includes(String(value.state)) ||
    !isText(value.title, 120) || !isText(value.message, 600) || !isText(value.regeneratePrompt, 2_000) ||
    !Array.isArray(value.orders) || value.orders.length > bulkPickupLimits.orders ||
    (value.state === "pending"
      ? !isBulkPickupUuid(value.idempotencyKey) || value.orders.length === 0
      : value.idempotencyKey !== null)) return null;
  const orders: AssistantReadyPickupOrder[] = [];
  let lineCount = 0;
  for (const order of value.orders) {
    if (!isRecord(order) || !isBulkPickupUuid(order.supplierOrderId) || !isText(order.negotiationNumber, 120) ||
      !isText(order.expectedUpdatedAt, 64) || Number.isNaN(Date.parse(order.expectedUpdatedAt)) ||
      typeof order.expectedLineFingerprint !== "string" || !/^[a-f0-9]{32}$/.test(order.expectedLineFingerprint) ||
      !Array.isArray(order.lines) || order.lines.length === 0) return null;
    const lines: AssistantReadyPickupLine[] = [];
    for (const line of order.lines) {
      if (!isRecord(line) || !isBulkPickupUuid(line.supplierOrderItemId) || !isText(line.code, 120) ||
        !isText(line.description, 600) || !Number.isSafeInteger(line.quantity) || (line.quantity as number) < 1) return null;
      lines.push({ supplierOrderItemId: line.supplierOrderItemId, code: line.code,
        description: line.description, quantity: line.quantity as number });
    }
    lineCount += lines.length;
    orders.push({ supplierOrderId: order.supplierOrderId, negotiationNumber: order.negotiationNumber,
      expectedUpdatedAt: order.expectedUpdatedAt, expectedLineFingerprint: order.expectedLineFingerprint, lines });
  }
  if (lineCount > bulkPickupLimits.lines) return null;
  return { kind: "safisa_ready_pickup", state: value.state as AssistantReadyPickupBlock["state"],
    title: value.title, message: value.message, orders,
    idempotencyKey: value.idempotencyKey as string | null, regeneratePrompt: value.regeneratePrompt };
}

export type ReadyPickupRequest = {
  orders: string[];
  code: string | null;
  quantity: number | null;
};

type PreviewOrder = BulkPickupPreview["orders"][number];

export type ReadyPickupSelection =
  | { kind: "orders"; orders: PreviewOrder[] }
  | { kind: "line"; order: PreviewOrder; line: PreviewOrder["lines"][number]; quantity: number }
  | { kind: "error"; message: string };

function comparable(value: string) {
  return value.toLocaleUpperCase("pt-BR").replace(/[^\p{L}\p{N}]/gu, "");
}

function units(quantity: number) {
  return `${quantity} ${quantity === 1 ? "unidade" : "unidades"}`;
}

function describeOrders(orders: PreviewOrder[]) {
  return orders.slice(0, 10).map((order) =>
    `Pedido ${order.negotiationNumber}: ${order.lines.slice(0, 10)
      .map((line) => `Cód. ${line.code} (${line.quantityToPickup})`).join(", ")}`).join("; ");
}

// Whole orders go through the all-or-nothing operation. One specific line or
// quantity goes through the existing single-line pickup.
export function selectReadyPickup(preview: BulkPickupPreview, request: ReadyPickupRequest): ReadyPickupSelection {
  if (preview.orders.length === 0) {
    return { kind: "error", message: "Nenhum item está pronto aguardando retirada agora." };
  }
  const wantedOrders = request.orders.map(comparable);
  const orders = wantedOrders.length
    ? preview.orders.filter((order) => wantedOrders.includes(comparable(order.negotiationNumber)))
    : preview.orders;
  const missing = request.orders.filter((wanted) =>
    !preview.orders.some((order) => comparable(order.negotiationNumber) === comparable(wanted)));
  if (missing.length) {
    return { kind: "error",
      message: `Sem itens prontos para retirar no Pedido ${missing.join(", ")}. Prontos agora: ${describeOrders(preview.orders)}.` };
  }
  if (request.code === null) {
    return request.quantity === null
      ? { kind: "orders", orders }
      : { kind: "error", message: "Para retirar uma quantidade específica, informe o código do item." };
  }

  const wantedCode = comparable(request.code);
  const matches = orders.flatMap((order) => order.lines
    .filter((line) => comparable(line.code) === wantedCode).map((line) => ({ order, line })));
  if (matches.length === 0) {
    return { kind: "error",
      message: `Cód. ${request.code} não está pronto para retirar. Prontos agora: ${describeOrders(orders)}.` };
  }
  if (matches.length === 1) {
    const { order, line } = matches[0];
    const quantity = request.quantity ?? line.quantityToPickup;
    return quantity > line.quantityToPickup
      ? { kind: "error", message: `Só há ${units(line.quantityToPickup)} do Cód. ${line.code} no Pedido ${order.negotiationNumber}.` }
      : { kind: "line", order, line, quantity };
  }
  const matchedOrders = orders.filter((order) => matches.some((match) => match.order === order));
  const coversOrders = matchedOrders.every((order) => order.lines.every((line) => comparable(line.code) === wantedCode));
  if (request.quantity === null && coversOrders) return { kind: "orders", orders: matchedOrders };
  return { kind: "error",
    message: `O Cód. ${request.code} está pronto em mais de uma linha (${matches.map(({ order, line }) =>
      `Pedido ${order.negotiationNumber}: ${line.quantityToPickup}`).join(", ")}). Pergunte de qual Pedido e prepare um por vez.` };
}

export function createReadyPickupErrorBlock(message: string): AssistantReadyPickupBlock {
  return { kind: "safisa_ready_pickup", state: "error", title: "Retirada não preparada", message: message.slice(0, 600),
    orders: [], idempotencyKey: null, regeneratePrompt: "Retira tudo que está pronto." };
}

export function createReadyPickupPreviewBlock(
  orders: PreviewOrder[],
  requestedOrders: string[],
  idempotencyKey: string,
): AssistantReadyPickupBlock {
  const total = orders.flatMap((order) => order.lines).reduce((sum, line) => sum + line.quantityToPickup, 0);
  return {
    kind: "safisa_ready_pickup",
    state: "pending",
    title: "Retirar os itens prontos?",
    message: `${units(total)} de ${orders.length} ${orders.length === 1 ? "Pedido" : "Pedidos"}. Ao confirmar, a retirada é registrada e os itens entram no estoque.`,
    orders: orders.map((order) => ({
      supplierOrderId: order.supplierOrderId,
      negotiationNumber: order.negotiationNumber,
      expectedUpdatedAt: order.expectedUpdatedAt,
      expectedLineFingerprint: order.expectedLineFingerprint,
      lines: order.lines.map((line) => ({ supplierOrderItemId: line.supplierOrderItemId, code: line.code,
        description: line.descriptionSnapshot, quantity: line.quantityToPickup })),
    })),
    idempotencyKey,
    regeneratePrompt: requestedOrders.length
      ? `Retira o que está pronto do Pedido ${requestedOrders.join(" e do Pedido ")}.`.slice(0, 2_000)
      : "Retira tudo que está pronto.",
  };
}

export function resolveReadyPickupBlock(
  block: AssistantReadyPickupBlock,
  state: Exclude<AssistantReadyPickupBlock["state"], "pending">,
  title: string,
  message: string,
): AssistantReadyPickupBlock {
  return { ...block, state, title, message, idempotencyKey: null };
}
