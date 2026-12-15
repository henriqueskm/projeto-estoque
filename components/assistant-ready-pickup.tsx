"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useState, useTransition } from "react";
import { useRouteMutation } from "@/components/route-transient-state";
import { useSafisaPickupAlerts } from "@/components/safisa-pickup-alert-provider";
import { resolveReadyPickupBlock, type AssistantReadyPickupBlock } from "@/lib/assistant-ready-pickup-block";
import { notifyInventoryDataChanged } from "@/lib/inventory-ui-events";
import { createBulkPickupAttempt } from "@/lib/safisa-bulk-pickup";
import { confirmSafisaBulkPickup } from "@/lib/safisa-bulk-pickup-actions";

const number = new Intl.NumberFormat("pt-BR");
const visibleLines = 12;

const tones: Record<AssistantReadyPickupBlock["state"], string> = {
  pending: "",
  success: "rounded-xl border border-emerald-200 bg-emerald-50/55 p-3",
  cancelled: "rounded-xl border border-border-neutral bg-white p-3",
  expired: "rounded-xl border border-amber-200 bg-amber-50/55 p-3",
  error: "rounded-xl border border-red-200 bg-red-50/45 p-3",
};

function firstLines(orders: AssistantReadyPickupBlock["orders"], limit: number) {
  const shown: AssistantReadyPickupBlock["orders"] = [];
  let left = limit;
  for (const order of orders) {
    if (left <= 0) break;
    shown.push({ ...order, lines: order.lines.slice(0, left) });
    left -= order.lines.length;
  }
  return shown;
}

export function AssistantReadyPickup({ block, disabled, onResolved, onPromptSelect }: {
  block: AssistantReadyPickupBlock;
  disabled: boolean;
  onResolved?: (block: AssistantReadyPickupBlock) => void;
  onPromptSelect?: (prompt: string) => void;
}) {
  const router = useRouter();
  const { refreshAlerts } = useSafisaPickupAlerts();
  const [isPending, startTransition] = useTransition();
  const [uncertain, setUncertain] = useState(false);
  const [showAll, setShowAll] = useState(false);
  const refresh = useCallback(() => {
    notifyInventoryDataChanged();
    void refreshAlerts();
    router.refresh();
  }, [refreshAlerts, router]);
  const runMutation = useRouteMutation(startTransition, refresh);
  // One identity per card: trying again after a lost answer repeats the same
  // operation instead of creating another pickup.
  const [attempt] = useState(() => block.state === "pending" && block.idempotencyKey
    ? createBulkPickupAttempt({
      orders: block.orders.map((order) => ({ supplierOrderId: order.supplierOrderId,
        expectedUpdatedAt: order.expectedUpdatedAt, expectedLineFingerprint: order.expectedLineFingerprint })),
      idempotencyKey: block.idempotencyKey,
    }) : null);
  const lineCount = block.orders.reduce((sum, order) => sum + order.lines.length, 0);
  const collapsed = !showAll && lineCount > visibleLines;
  const shownOrders = collapsed ? firstLines(block.orders, visibleLines) : block.orders;

  function confirm() {
    if (!attempt || !onResolved) return;
    setUncertain(false);
    runMutation(async () => {
      const result = await attempt.submit(confirmSafisaBulkPickup);
      if (!result) return;
      if (result.ok) {
        refresh();
        const { totalStockEntryQuantity, orderCount } = result.receipt;
        onResolved(resolveReadyPickupBlock(block, "success", "Retirada concluída",
          `${number.format(totalStockEntryQuantity)} ${totalStockEntryQuantity === 1 ? "unidade retirada e lançada" : "unidades retiradas e lançadas"} no estoque, de ${orderCount} ${orderCount === 1 ? "Pedido" : "Pedidos"}.`));
      } else if (result.stale) {
        onResolved(resolveReadyPickupBlock(block, "expired", "Os Pedidos mudaram",
          "Algo mudou depois desta prévia. Nada foi retirado agora. Gere uma nova para conferir as quantidades atuais."));
      } else if (result.transportUncertain) {
        setUncertain(true);
      } else {
        onResolved(resolveReadyPickupBlock(block, "error", "Retirada não concluída", result.error));
      }
    });
  }

  return <div className="min-w-0">
    <div className={tones[block.state]}>
      <p className="text-[0.65rem] font-black tracking-[0.12em] text-emerald-800 uppercase">Retirada e entrada no estoque</p>
      <h3 className="text-base font-black text-text-primary sm:text-lg">{block.title}</h3>
      <p className="mt-1 text-sm font-semibold text-text-muted">{block.message}</p>
    </div>
    {shownOrders.length ? <ul className="mt-3 space-y-2">
      {shownOrders.map((order) => <li key={order.supplierOrderId} className="min-w-0 rounded-xl border border-border-neutral bg-white p-3">
        <Link href={`/pedidos?order=${order.supplierOrderId}`} className="nk-focus rounded text-sm font-black text-text-primary underline decoration-border-neutral underline-offset-4">Pedido {order.negotiationNumber}</Link>
        <ul className="mt-1 divide-y divide-border-neutral">
          {order.lines.map((line) => <li key={line.supplierOrderItemId} className="flex min-w-0 items-start gap-3 py-2">
            <div className="min-w-0 flex-1 [overflow-wrap:anywhere]">
              <p className="text-sm font-black text-text-primary"><span className="text-text-muted">Cód.</span> {line.code}</p>
              <p className="text-xs font-semibold text-text-muted">{line.description}</p>
            </div>
            <p className="shrink-0 text-base font-black text-text-primary tabular-nums">{number.format(line.quantity)} <span className="text-xs font-semibold text-text-muted">un.</span></p>
          </li>)}
        </ul>
      </li>)}
    </ul> : null}
    {collapsed ? <button type="button" onClick={() => setShowAll(true)} className="nk-focus mt-2 min-h-11 w-full rounded-xl border border-border-neutral bg-white px-3 text-sm font-black text-text-primary">
      Ver todos os {number.format(lineCount)} itens
    </button> : null}
    {uncertain ? <p role="alert" className="mt-3 text-sm font-semibold text-red-800">
      Não deu para confirmar o resultado. Toque em Tentar novamente: a mesma retirada nunca é feita duas vezes.
    </p> : null}
    {block.state === "pending" ? <div className="mt-4 grid grid-cols-[1fr_auto] gap-2">
      <button type="button" disabled={disabled || isPending || !onResolved} aria-busy={isPending} onClick={confirm}
        className="nk-focus min-h-11 rounded-xl bg-emerald-700 px-3 text-sm font-black text-white hover:bg-emerald-800 disabled:cursor-not-allowed disabled:opacity-50">
        {isPending ? "Registrando..." : uncertain ? "Tentar novamente" : "Confirmar retirada"}
      </button>
      <button type="button" disabled={disabled || isPending || uncertain || !onResolved}
        onClick={() => onResolved?.(resolveReadyPickupBlock(block, "cancelled", "Retirada cancelada", "Nada foi alterado."))}
        className="nk-focus min-h-11 rounded-xl border border-border-neutral bg-white px-4 text-sm font-black text-text-primary disabled:opacity-50">Cancelar</button>
    </div> : null}
    {block.state === "expired" ? <button type="button" disabled={disabled || !onPromptSelect} onClick={() => onPromptSelect?.(block.regeneratePrompt)}
      className="nk-focus mt-4 min-h-11 rounded-xl bg-brand-charcoal px-4 text-sm font-black text-white disabled:opacity-50">Gerar nova prévia</button> : null}
  </div>;
}
