"use client";

import { buildSupplierOrderFormLines } from "@/lib/supplier-order-form-lines";

import Link from "next/link";
import { useWorkspaceScroll } from "@/components/workspace-state-provider";
import { useSemanticWorkspaceState, useSemanticTransient } from "@/components/semantic-back-provider";
import { RouteMutationBoundary, useRouteMutation, useRouteMutationPending, useRouteTransientCleanup } from "@/components/route-transient-state";
import { orderWorkspaceDefaults } from "@/lib/workspace-state";
import { useRouter } from "next/navigation";
import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  useTransition,
  type RefObject,
  type SetStateAction,
} from "react";
import { createPortal } from "react-dom";
import {
  cancelSupplierOrder,
  cancelSupplierOrderRemaining,
  createSupplierOrder,
  createSupplierOrderStockEntryAction,
  finalizeSupplierOrder,
  markSupplierOrderAllPicked,
  updateSupplierOrder,
} from "@/app/(authenticated)/pedidos/actions";
import { CommercialConfigurationImage } from "@/components/commercial-configuration-image";
import { CompatibleKitImages } from "@/components/compatible-kit-images";
import {
  CheckIcon,
  ChevronDownIcon,
  CloseIcon,
  OrdersIcon,
  PlusIcon,
  SearchIcon,
  TrashIcon,
} from "@/components/icons";
import { getServoFamilyLabel } from "@/lib/inventory-family";
import { customerFacingInventoryLabels } from "@/lib/customer-facing-inventory-labels";
import { getSafisaPickupAlertKind } from "@/lib/safisa-pickup-alerts-contract";
import { getSupplierOrderGlobalActionVisibility } from "@/lib/supplier-order-global-actions";
import { runSupplierOrderConfirmationMutation } from "@/lib/supplier-order-stale-conflict";
import {
  isLatestSupplierOrderRequest,
  mergeSupplierOrderMedia,
} from "@/lib/supplier-orders-client-state";
import type { CompatibleKitImageOption } from "@/lib/compatible-kit-images";
import type {
  CreateSupplierOrderInput,
  SupplierOrderCatalogConfiguration,
  SupplierOrderCatalogPhysicalItem,
  SupplierOrderCatalog,
  SupplierOrderClosureKind,
  SupplierOrderDetailData,
  SupplierOrderEvent,
  SupplierOrderItem,
  SupplierOrderMediaData,
  SupplierOrderLineInput,
  SupplierOrderReceipt,
  SupplierOrderSearchData,
  SupplierOrderSummariesData,
  SupplierOrderStatus,
  SupplierOrderStockEntryReceipt,
  SupplierOrderSummary,
  SupplierOrderView,
  UpdateSupplierOrderInput,
} from "@/lib/supplier-orders-types";
import { useDocumentScrollLock } from "@/lib/use-document-scroll-lock";

type SupplierOrdersWorkspaceProps = {
  data: SupplierOrderSummariesData;
  view: SupplierOrderView;
  initialOrderId: string | null;
};

type StatusFilter = "ALL" | Exclude<SupplierOrderStatus, "CANCELLED">;
type PeriodFilter = "ALL" | "7" | "30" | "90" | "MONTH";
type OrderSort = "RECENT" | "OLDEST" | "NUMBER";
type HistoryClosureFilter =
  | "ALL"
  | SupplierOrderClosureKind
  | "WAITING_STOCK";
type HistorySort = "CLOSED_RECENT" | "CLOSED_OLDEST" | "ORDER_RECENT" | "NUMBER";
type ConfirmationKind = "MARK_ALL" | "CANCEL" | "CANCEL_REMAINING";
type CatalogGroup =
  | "CONFIGURATIONS"
  | "SERVO"
  | "INSTALLATION_KIT"
  | "REPAIR_KIT"
  | "LOOSE_PART";

type DraftLine = {
  localId: string;
  existingId: string | null;
  kind: "ITEM" | "COMMERCIAL_CONFIGURATION";
  itemId: string | null;
  configurationId: string | null;
  commercialCodeId: string | null;
  code: string;
  description: string;
  imageUrl: string | null;
  compatibleKitImages: CompatibleKitImageOption[];
  model: string | null;
  typeLabel: string;
  quantity: number;
  notes: string;
  pickedQuantity: number;
  stockedQuantity: number;
  readyQuantity: number;
  cancelledQuantity: number;
  identityLocked: boolean;
};

type StockEntryDraft = {
  included: boolean;
  quantity: number;
};

const maximumInteger = 2_147_483_647;
const quantityFormatter = new Intl.NumberFormat("pt-BR");

function formatCount(
  value: number,
  singular: string,
  plural: string,
) {
  return `${quantityFormatter.format(value)} ${
    value === 1 ? singular : plural
  }`;
}

const statusDetails: Record<
  SupplierOrderStatus,
  { label: string; className: string }
> = {
  PENDING: {
    label: "Pendente",
    className: "border-amber-200 bg-amber-50 text-amber-950",
  },
  PARTIAL: {
    label: "Parcial",
    className: "border-sky-200 bg-sky-50 text-sky-950",
  },
  COMPLETED: {
    label: "Concluído",
    className: "border-emerald-200 bg-emerald-50 text-emerald-950",
  },
  CANCELLED: {
    label: "Cancelado",
    className: "border-red-200 bg-red-50 text-red-900",
  },
};

const orderItemTypeLabels = {
  SERVO: customerFacingInventoryLabels.looseServo,
  INSTALLATION_KIT: "Kit de instalação",
  REPAIR_KIT: "Jogo de reparo",
  LOOSE_PART: "Peça avulsa",
} as const;

function normalizeSearch(value: string) {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLocaleLowerCase("pt-BR");
}

function OrderItemImageButton({
  code,
  compatibleKitImages,
  imageUrl,
}: {
  code: string;
  compatibleKitImages: CompatibleKitImageOption[];
  imageUrl: string | null;
}) {
  if (compatibleKitImages.length > 0) {
    return (
      <CompatibleKitImages
        kitCode={code}
        options={compatibleKitImages}
      />
    );
  }

  if (!imageUrl) {
    return null;
  }

  return (
    <CommercialConfigurationImage
      commercialCodes={[code]}
      imageUrl={imageUrl}
      triggerVariant="icon-button"
    />
  );
}

function OrderItemImageCode({
  code,
  compatibleKitImages,
  imageUrl,
}: {
  code: string;
  compatibleKitImages: CompatibleKitImageOption[];
  imageUrl: string | null;
}) {
  if (compatibleKitImages.length > 0) {
    return (
      <CompatibleKitImages
        kitCode={code}
        options={compatibleKitImages}
        triggerLabel={`Ver imagem do Cód. ${code}`}
        triggerText={code}
        triggerVariant="code-link"
      />
    );
  }

  if (imageUrl) {
    return (
      <CommercialConfigurationImage
        commercialCodes={[code]}
        imageUrl={imageUrl}
        triggerLabel={`Ver imagem do Cód. ${code}`}
        triggerText={code}
        triggerVariant="code-link"
      />
    );
  }

  return (
    <span className="pt-0.5 font-mono text-lg font-black text-text-primary sm:text-sm">
      {code}
    </span>
  );
}

function PickupReadyIcon({ className = "size-5" }: { className?: string }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
    >
      <path d="m3.5 7.5 8.5-4 8.5 4-8.5 4-8.5-4Z" />
      <path d="M3.5 7.5v8.8L12 20.5l3.2-1.6M12 11.5v4" />
      <path d="m16.2 16.6 1.5 1.5 3-3.2" />
    </svg>
  );
}

function formatOrderDate(value: string) {
  const [year, month, day] = value.split("-");
  return year && month && day ? `${day}/${month}/${year}` : value;
}

function formatCompactOrderDate(value: string) {
  const [year, month, day] = value.split("-");
  return year && month && day
    ? `${day}/${month}/${year.slice(-2)}`
    : value;
}

function formatDateTime(value: string | null) {
  if (!value) {
    return "Não informado";
  }

  return new Intl.DateTimeFormat("pt-BR", {
    dateStyle: "short",
    timeStyle: "short",
  }).format(new Date(value));
}

function getLocalDateInputValue() {
  const today = new Date();
  const year = today.getFullYear();
  const month = String(today.getMonth() + 1).padStart(2, "0");
  const day = String(today.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function compareText(first: string, second: string) {
  return first.localeCompare(second, "pt-BR", {
    numeric: true,
    sensitivity: "base",
  });
}

function lineIdentity(line: DraftLine) {
  return line.kind === "ITEM"
    ? `ITEM:${line.itemId}`
    : `CONFIGURATION:${line.configurationId}:${line.commercialCodeId ?? "NONE"}`;
}

function itemTypeLabel(itemType: SupplierOrderItem["itemTypeSnapshot"]) {
  return itemType === "COMMERCIAL_CONFIGURATION"
    ? customerFacingInventoryLabels.completeServoKit
    : orderItemTypeLabels[itemType];
}

function compactItemTypeLabel(
  itemType: SupplierOrderItem["itemTypeSnapshot"],
) {
  const labels = {
    COMMERCIAL_CONFIGURATION:
      customerFacingInventoryLabels.completeServoKit,
    SERVO: "Servo",
    INSTALLATION_KIT: "Kit",
    REPAIR_KIT: "Reparo",
    LOOSE_PART: "Peça",
  } as const;

  return labels[itemType];
}

function StatusBadge({
  compact = false,
  large = false,
  status,
}: {
  compact?: boolean;
  large?: boolean;
  status: SupplierOrderStatus;
}) {
  const details = statusDetails[status];

  return (
    <span
      className={`inline-flex rounded-full border font-black ${
        large
          ? "px-3 py-1 text-sm"
          : compact
          ? "px-1.5 py-0.5 text-[0.62rem]"
          : "px-2.5 py-1 text-xs"
      } ${details.className}`}
    >
      {details.label}
    </span>
  );
}

function SafisaPickupBadge({
  order,
  large = false,
}: {
  order: SupplierOrderSummary;
  large?: boolean;
}) {
  const kind = getSafisaPickupAlertKind({
    orderedQuantity: order.orderedQuantity,
    cancelledQuantity: order.cancelledQuantity,
    readyQuantity: order.readyQuantity,
    readyWaitingPickupQuantity: order.readyWaitingPickupQuantity,
  });

  if (!kind) return null;

  return (
    <span
      className={`inline-flex rounded-full border font-black ${
        large ? "px-3 py-1 text-sm" : "px-1.5 py-0.5 text-[0.58rem]"
      } ${
        kind === "FULLY_READY"
          ? "border-emerald-200 bg-emerald-50 text-emerald-900"
          : "border-sky-200 bg-sky-50 text-sky-900"
      }`}
    >
      {kind === "FULLY_READY"
        ? "Pronto para retirada"
        : "Há unidades prontas"}
    </span>
  );
}

function ClosureBadge({
  closureKind,
  compact = false,
  large = false,
}: {
  closureKind: SupplierOrderClosureKind | null;
  compact?: boolean;
  large?: boolean;
}) {
  const finalized = closureKind === "FINALIZED";
  const cancelled = closureKind === "CANCELLED";

  return (
    <span
      className={`inline-flex rounded-full border font-black ${
        large
          ? "px-3 py-1 text-sm"
          : compact
          ? "px-1.5 py-0.5 text-[0.62rem]"
          : "px-2.5 py-1 text-xs"
      } ${
        finalized
          ? "border-emerald-200 bg-emerald-50 text-emerald-950"
          : cancelled
            ? "border-red-200 bg-red-50 text-red-900"
            : "border-slate-200 bg-slate-50 text-text-muted"
      }`}
    >
      {finalized ? "Finalizado" : cancelled ? "Cancelado" : "Encerrado"}
    </span>
  );
}

function OrdersViewTabs({ view }: { view: SupplierOrderView }) {
  return (
    <nav
      aria-label="Visualização dos pedidos"
      className="mt-4 grid grid-cols-2 rounded-xl border border-border-neutral bg-surface p-1 sm:inline-grid sm:min-w-[25rem]"
    >
      {[
        { href: "/pedidos?view=active", label: "Pedidos ativos", value: "active" },
        { href: "/pedidos?view=history", label: "Histórico", value: "history" },
      ].map((tab) => {
        const active = view === tab.value;

        return (
          <Link
            key={tab.value}
            href={tab.href}
            aria-current={active ? "page" : undefined}
            className={`nk-focus flex min-h-12 items-center justify-center rounded-lg px-3 text-center text-base font-black transition sm:min-h-11 sm:text-sm ${
              active
                ? "bg-brand-charcoal text-white shadow-sm"
                : "text-text-muted hover:bg-app-background hover:text-text-primary"
            }`}
          >
            {tab.label}
          </Link>
        );
      })}
    </nav>
  );
}

function PickupProgress({
  order,
  showCancelled = true,
}: {
  order: SupplierOrderSummary;
  showCancelled?: boolean;
}) {
  const percentage = Math.max(0, Math.min(100, order.pickupPercentage));

  return (
    <div className="min-w-28 sm:min-w-36">
      <div className="flex items-center justify-between gap-3 text-xs font-bold text-text-muted">
        <span>
          <span className="sm:hidden">
            {quantityFormatter.format(order.pickedQuantity)}/
            {quantityFormatter.format(order.orderedQuantity)}
          </span>
          <span className="hidden sm:inline">
            {quantityFormatter.format(order.pickedQuantity)} de{" "}
            {quantityFormatter.format(order.orderedQuantity)} retirados
          </span>
        </span>
        <span>{quantityFormatter.format(Math.round(percentage))}%</span>
      </div>
      <div
        className="mt-1.5 h-2 overflow-hidden rounded-full bg-slate-200"
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={order.orderedQuantity}
        aria-valuenow={order.pickedQuantity}
        aria-label={`Retirada do pedido ${order.negotiationNumber}`}
      >
        <span
          className="block h-full rounded-full bg-emerald-600"
          style={{ width: `${percentage}%` }}
        />
      </div>
      {showCancelled && order.cancelledQuantity > 0 ? (
        <p className="mt-1 text-[0.68rem] font-bold text-red-800">
          {quantityFormatter.format(order.cancelledQuantity)} cancelados
        </p>
      ) : null}
    </div>
  );
}

function dayOffsetDateValue(offsetDays: number) {
  const date = new Date();
  date.setDate(date.getDate() + offsetDays);
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}

function friendlyOrderDate(value: string) {
  if (value === dayOffsetDateValue(0)) return "Hoje";
  if (value === dayOffsetDateValue(-1)) return "Ontem";
  return formatCompactOrderDate(value);
}

// Phones get one readable card per order; desktop keeps the tables.
function OrderMobileCards({
  orders,
  view,
  onOpen,
}: {
  orders: SupplierOrderSummary[];
  view: SupplierOrderView;
  onOpen: (orderId: string) => void;
}) {
  return (
    <ul className="space-y-3 sm:hidden" aria-label="Pedidos">
      {orders.map((order) => {
        const percentage = Math.max(0, Math.min(100, order.pickupPercentage));

        return (
          <li key={order.id}>
            <button
              type="button"
              aria-label={
                view === "history"
                  ? `Abrir pedido ${order.negotiationNumber} no histórico`
                  : `Abrir pedido ${order.negotiationNumber}`
              }
              onClick={() => onOpen(order.id)}
              className="nk-focus block w-full min-w-0 rounded-2xl border border-border-neutral bg-surface p-4 text-left shadow-sm transition hover:border-brand-gold-dark"
            >
              <span className="flex items-start justify-between gap-3">
                <span className="min-w-0">
                  <span className="block text-sm font-bold text-text-muted">
                    Pedido
                  </span>
                  <span className="block [overflow-wrap:anywhere] font-mono text-xl leading-7 font-black text-text-primary">
                    {order.negotiationNumber}
                  </span>
                </span>
                <span className="shrink-0 text-base font-bold text-text-muted tabular-nums">
                  {friendlyOrderDate(order.orderDate)}
                </span>
              </span>

              <span className="mt-2 flex flex-wrap items-center gap-2">
                {view === "history" ? (
                  <ClosureBadge closureKind={order.closureKind} large />
                ) : (
                  <StatusBadge status={order.status} large />
                )}
                {view === "active" ? (
                  <SafisaPickupBadge order={order} large />
                ) : null}
              </span>

              <span className="mt-3 flex items-baseline justify-between gap-3">
                <span className="text-lg font-black text-text-primary">
                  <span className="font-mono tabular-nums">
                    {quantityFormatter.format(order.pickedQuantity)}
                  </span>{" "}
                  de{" "}
                  <span className="font-mono tabular-nums">
                    {quantityFormatter.format(order.orderedQuantity)}
                  </span>{" "}
                  retirados
                </span>
                <span className="text-base font-bold text-text-muted tabular-nums">
                  {quantityFormatter.format(Math.round(percentage))}%
                </span>
              </span>
              <span
                className="mt-1.5 block h-2.5 overflow-hidden rounded-full bg-slate-200"
                role="progressbar"
                aria-valuemin={0}
                aria-valuemax={order.orderedQuantity}
                aria-valuenow={order.pickedQuantity}
                aria-label={`Retirada do pedido ${order.negotiationNumber}`}
              >
                <span
                  className="block h-full rounded-full bg-emerald-600"
                  style={{ width: `${percentage}%` }}
                />
              </span>

              <span className="mt-2 block space-y-0.5 text-base leading-6">
                <span className="block text-text-muted">
                  {formatCount(order.lineCount, "item", "itens")}
                </span>
                {order.cancelledQuantity > 0 ? (
                  <span className="block font-bold text-red-800">
                    {formatCount(order.cancelledQuantity, "cancelado", "cancelados")}
                  </span>
                ) : null}
                {view === "active" &&
                order.status === "COMPLETED" &&
                order.isActiveOrder ? (
                  <span className="block font-bold text-emerald-800">
                    Aguardando finalização
                  </span>
                ) : null}
                {order.waitingStockQuantity > 0 ? (
                  <span className="block font-bold text-amber-900">
                    {quantityFormatter.format(order.waitingStockQuantity)}{" "}
                    aguardando entrada no estoque
                  </span>
                ) : null}
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

// Phones: the common situations are big shortcuts; period and order stay
// under "Mais filtros", like the stock History screen.
function MobileOrderShortcuts<T extends string>({
  label,
  options,
  value,
  onChange,
  filtersOpen,
  onToggleFilters,
  controlsId,
  extraFilterCount,
}: {
  label: string;
  options: Array<{ value: T; label: string; count?: number }>;
  value: T;
  onChange: (value: T) => void;
  filtersOpen: boolean;
  onToggleFilters: () => void;
  controlsId: string;
  extraFilterCount: number;
}) {
  return (
    <div className="sm:hidden">
      <nav aria-label={label} className="mt-3 flex flex-wrap gap-2">
        {options.map((option) => {
          const isActive = option.value === value;

          return (
            <button
              key={option.value}
              type="button"
              aria-pressed={isActive}
              onClick={() => onChange(option.value)}
              className={`nk-focus inline-flex min-h-12 items-center gap-2 rounded-full border px-4 text-base font-bold transition ${
                isActive
                  ? "border-brand-charcoal bg-brand-charcoal text-white"
                  : "border-border-neutral bg-white text-text-primary hover:bg-app-background"
              }`}
            >
              {option.label}
              {option.count !== undefined ? (
                <span
                  className={`font-mono tabular-nums ${isActive ? "text-white" : "text-text-muted"}`}
                >
                  {quantityFormatter.format(option.count)}
                </span>
              ) : null}
            </button>
          );
        })}
      </nav>
      <button
        type="button"
        aria-expanded={filtersOpen}
        aria-controls={controlsId}
        onClick={onToggleFilters}
        className="nk-focus mt-3 flex min-h-12 w-full flex-wrap items-center justify-between gap-2 rounded-xl border border-border-neutral bg-white px-4 text-base font-bold text-text-primary"
      >
        <span>{filtersOpen ? "Menos filtros" : "Mais filtros"}</span>
        <span className="text-sm text-text-muted">
          {extraFilterCount > 0
            ? `${extraFilterCount} ${extraFilterCount === 1 ? "filtro ativo" : "filtros ativos"}`
            : "Período, ordem…"}
        </span>
      </button>
    </div>
  );
}

function useAccessibleDialog(
  dialogRef: RefObject<HTMLDivElement | null>,
  initialFocusRef: RefObject<HTMLElement | null>,
  isPending: boolean,
  onClose: () => void,
) {
  useDocumentScrollLock();

  useEffect(() => {
    const previouslyFocused =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    window.requestAnimationFrame(() => initialFocusRef.current?.focus());

    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape" && !isPending) {
        if (
          document.querySelector('[data-commercial-image-dialog="true"]') ||
          document.querySelector(
            '[data-compatible-kit-images-dialog="true"]',
          )
        ) {
          return;
        }

        event.preventDefault();
        onClose();
        return;
      }

      if (event.key !== "Tab" || !dialogRef.current) {
        return;
      }

      const focusableElements = Array.from(
        dialogRef.current.querySelectorAll<HTMLElement>(
          'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), summary, a[href], [tabindex]:not([tabindex="-1"])',
        ),
      ).filter((element) => element.offsetParent !== null);
      const firstElement = focusableElements[0];
      const lastElement = focusableElements.at(-1);

      if (!firstElement || !lastElement) {
        return;
      }

      if (event.shiftKey && document.activeElement === firstElement) {
        event.preventDefault();
        lastElement.focus();
      } else if (!event.shiftKey && document.activeElement === lastElement) {
        event.preventDefault();
        firstElement.focus();
      }
    }

    document.addEventListener("keydown", handleKeyDown);

    return () => {
      document.removeEventListener("keydown", handleKeyDown);
      window.requestAnimationFrame(() => previouslyFocused?.focus());
    };
  }, [dialogRef, initialFocusRef, isPending, onClose]);
}

function DialogShell({
  children,
  closeButtonRef,
  compactMobileHeader = false,
  descriptionId,
  dialogRef,
  headerActions,
  isPending,
  onClose,
  title,
  titleId,
  wide = false,
  semanticTransient = true,
}: {
  children: React.ReactNode;
  closeButtonRef?: RefObject<HTMLButtonElement | null>;
  compactMobileHeader?: boolean;
  descriptionId: string;
  dialogRef: RefObject<HTMLDivElement | null>;
  headerActions?: React.ReactNode;
  isPending: boolean;
  onClose: () => void;
  title: string;
  titleId: string;
  wide?: boolean;
  semanticTransient?: boolean;
}) {
  useSemanticTransient(semanticTransient, onClose, isPending);
  return createPortal(
    <div
      ref={dialogRef}
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      aria-describedby={descriptionId}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !isPending) {
          onClose();
        }
      }}
      className="fixed inset-0 z-[110] flex items-center justify-center bg-black/65 p-2 pt-[max(0.5rem,env(safe-area-inset-top))] pr-[max(0.5rem,env(safe-area-inset-right))] pb-[max(0.5rem,env(safe-area-inset-bottom))] pl-[max(0.5rem,env(safe-area-inset-left))] backdrop-blur-[2px] sm:p-5"
    >
      <div
        className={`nk-dialog-enter flex max-h-[min(46rem,calc(100dvh-1rem))] w-full flex-col overflow-hidden rounded-2xl border border-brand-charcoal/15 bg-surface shadow-[0_28px_90px_-36px_rgba(0,0,0,0.85)] ${
          wide ? "max-w-[61.25rem]" : "max-w-xl"
        }`}
      >
        <div
          className={`relative z-20 flex shrink-0 items-start justify-between gap-3 overflow-visible border-b border-white/10 bg-gradient-to-br from-brand-charcoal to-brand-charcoal-soft text-white ${
            compactMobileHeader
              ? "px-3 py-2 sm:px-4 sm:py-2.5"
              : "px-4 py-3 sm:px-5 sm:py-4"
          }`}
        >
          <div className="min-w-0">
            <h2
              id={titleId}
              className={`truncate font-black ${
                compactMobileHeader ? "text-lg sm:text-xl" : "text-xl"
              }`}
            >
              {title}
            </h2>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {headerActions}
            <button
              ref={closeButtonRef}
              type="button"
              aria-label="Fechar"
              disabled={isPending}
              onClick={onClose}
              className={`nk-focus inline-flex shrink-0 items-center justify-center rounded-xl border border-white/20 transition hover:border-brand-gold hover:bg-white/10 disabled:cursor-not-allowed disabled:opacity-50 ${
                compactMobileHeader ? "size-10 sm:size-11" : "size-11"
              }`}
            >
              <CloseIcon className="size-5" />
            </button>
          </div>
        </div>
        {children}
      </div>
    </div>,
    document.body,
  );
}

function QuantityControl({
  disabled,
  label,
  maximum,
  minimum,
  onChange,
  value,
}: {
  disabled?: boolean;
  label: string;
  maximum: number;
  minimum: number;
  onChange: (value: number) => void;
  value: number;
}) {
  function update(rawValue: number) {
    onChange(Math.max(minimum, Math.min(maximum, rawValue)));
  }

  return (
    <div className="inline-flex items-center rounded-xl border border-border-neutral bg-surface">
      <button
        type="button"
        aria-label={`Diminuir ${label}`}
        disabled={disabled || value <= minimum}
        onClick={() => update(value - 1)}
        className="nk-focus inline-flex size-11 items-center justify-center rounded-l-xl text-xl font-black text-text-primary transition hover:bg-app-background disabled:cursor-not-allowed disabled:opacity-35"
      >
        −
      </button>
      <input
        type="number"
        aria-label={label}
        inputMode="numeric"
        min={minimum}
        max={maximum}
        value={value}
        disabled={disabled}
        onChange={(event) => {
          const parsed = Number(event.target.value);
          if (Number.isInteger(parsed)) {
            update(parsed);
          }
        }}
        className="nk-focus h-11 w-16 border-x border-border-neutral bg-white text-center font-mono font-black text-text-primary disabled:bg-slate-100"
      />
      <button
        type="button"
        aria-label={`Aumentar ${label}`}
        disabled={disabled || value >= maximum}
        onClick={() => update(value + 1)}
        className="nk-focus inline-flex size-11 items-center justify-center rounded-r-xl text-xl font-black text-text-primary transition hover:bg-app-background disabled:cursor-not-allowed disabled:opacity-35"
      >
        +
      </button>
    </div>
  );
}

function CompactQuantityControl({
  disabled,
  label,
  maximum,
  minimum,
  onChange,
  value,
}: {
  disabled?: boolean;
  label: string;
  maximum: number;
  minimum: number;
  onChange: (value: number) => void;
  value: number;
}) {
  function update(rawValue: number) {
    onChange(Math.max(minimum, Math.min(maximum, rawValue)));
  }

  return (
    <div className="inline-flex items-center rounded-lg border border-border-neutral bg-surface">
      <button
        type="button"
        aria-label={`Diminuir ${label}`}
        disabled={disabled || value <= minimum}
        onClick={() => update(value - 1)}
        className="nk-focus inline-flex size-11 shrink-0 items-center justify-center rounded-l-lg text-base font-black text-text-primary sm:size-8 disabled:cursor-not-allowed disabled:opacity-35"
      >
        −
      </button>
      <input
        type="number"
        aria-label={label}
        inputMode="numeric"
        min={minimum}
        max={maximum}
        value={value}
        disabled={disabled}
        onChange={(event) => {
          const parsed = Number(event.target.value);
          if (Number.isInteger(parsed)) {
            update(parsed);
          }
        }}
        className="nk-focus h-11 w-16 min-w-0 border-x border-border-neutral bg-white text-center font-mono text-base font-black tabular-nums text-text-primary sm:h-8 sm:w-14 sm:text-sm disabled:bg-slate-100"
      />
      <button
        type="button"
        aria-label={`Aumentar ${label}`}
        disabled={disabled || value >= maximum}
        onClick={() => update(value + 1)}
        className="nk-focus inline-flex size-11 shrink-0 items-center justify-center rounded-r-lg text-base font-black text-text-primary sm:size-8 disabled:cursor-not-allowed disabled:opacity-35"
      >
        +
      </button>
    </div>
  );
}

function OrderFormDialog({
  catalog,
  events,
  initialItems,
  mode,
  onClose,
  onSaved,
  onStale,
  order,
}: {
  catalog: SupplierOrderCatalog;
  events: SupplierOrderEvent[];
  initialItems: SupplierOrderItem[];
  mode: "CREATE" | "EDIT";
  onClose: () => void;
  onSaved: (orderId: string, message: string) => void;
  onStale: (message: string) => void;
  order: SupplierOrderSummary | null;
}) {
  const titleId = useId();
  const descriptionId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  const firstInputRef = useRef<HTMLInputElement>(null);
  const idempotencyKeyRef = useRef<string | null>(null);
  const [negotiationNumber, setNegotiationNumber] = useState(
    order?.negotiationNumber ?? "",
  );
  const [orderDate, setOrderDate] = useState(
    order?.orderDate ?? getLocalDateInputValue(),
  );
  const [notes, setNotes] = useState(order?.notes ?? "");
  const movedLineIds = useMemo(
    () =>
      new Set(
        events.flatMap((event) =>
          event.supplierOrderItemId ? [event.supplierOrderItemId] : [],
        ),
      ),
    [events],
  );
  const [lines, setLines] = useState<DraftLine[]>(() =>
    initialItems.map((item) => ({
      localId: item.id,
      existingId: item.id,
      kind:
        item.itemTypeSnapshot === "COMMERCIAL_CONFIGURATION"
          ? "COMMERCIAL_CONFIGURATION"
          : "ITEM",
      itemId: item.itemId,
      configurationId: item.commercialConfigurationId,
      commercialCodeId: item.commercialConfigurationCodeId,
      code: item.commercialCodeSnapshot ?? item.codeSnapshot,
      description: item.descriptionSnapshot,
      imageUrl: item.imageUrl,
      compatibleKitImages: item.compatibleKitImages,
      model: item.modelSnapshot,
      typeLabel: itemTypeLabel(item.itemTypeSnapshot),
      quantity: item.orderedQuantity,
      notes: item.notes ?? "",
      pickedQuantity: item.pickedQuantity,
      stockedQuantity: item.stockedQuantity,
      readyQuantity: item.readyQuantity,
      cancelledQuantity: item.cancelledQuantity,
      identityLocked:
        item.readyQuantity > 0 ||
        item.pickedQuantity > 0 ||
        item.stockedQuantity > 0 ||
        item.cancelledQuantity > 0 ||
        movedLineIds.has(item.id),
    })),
  );
  const [catalogSearch, setCatalogSearch] = useState("");
  const [openCatalogGroup, setOpenCatalogGroup] =
    useState<CatalogGroup | null>(null);
  const [openConfigurationFamilies, setOpenConfigurationFamilies] =
    useState<Set<string>>(new Set());
  const [selectedAliases, setSelectedAliases] = useState<
    Record<string, string>
  >({});
  const [error, setError] = useState<string | null>(null);
  const [reloadRequired, setReloadRequired] = useState(false);
  const [isPending, startTransition] = useTransition();
  const runMutation = useRouteMutation(startTransition);

  useAccessibleDialog(dialogRef, firstInputRef, isPending, onClose);

  const normalizedCatalogSearch = normalizeSearch(catalogSearch.trim());
  const hasCatalogSearch = normalizedCatalogSearch.length > 0;
  const lineIdentities = useMemo(
    () => new Set(lines.map(lineIdentity)),
    [lines],
  );
  const filteredPhysicalItems = useMemo(
    () =>
      catalog.physicalItems.filter((item) =>
        [
          item.code,
          item.description,
          item.model,
          orderItemTypeLabels[item.itemType],
        ].some((value) =>
          value
            ? normalizeSearch(value).includes(normalizedCatalogSearch)
            : false,
        ),
      ),
    [catalog.physicalItems, normalizedCatalogSearch],
  );
  const filteredConfigurations = useMemo(
    () =>
      catalog.configurations.filter((configuration) =>
        [
          configuration.description,
          configuration.servoCode,
          configuration.servoDescription,
          configuration.servoModel,
          configuration.installationKitCode,
          configuration.installationKitDescription,
          ...configuration.aliases.map((alias) => alias.code),
        ].some((value) =>
          value
            ? normalizeSearch(value).includes(normalizedCatalogSearch)
            : false,
        ),
      ),
    [catalog.configurations, normalizedCatalogSearch],
  );
  const physicalCatalogGroups = useMemo(
    () =>
      [
        {
          id: "SERVO" as const,
          label: "Servoembreagens",
        },
        {
          id: "INSTALLATION_KIT" as const,
          label: "Kits instalação",
        },
        {
          id: "REPAIR_KIT" as const,
          label: "Jogos reparo",
        },
        {
          id: "LOOSE_PART" as const,
          label: "Peças avulsas",
        },
      ].map((group) => ({
        ...group,
        items: filteredPhysicalItems.filter(
          (item) => item.itemType === group.id,
        ),
      })),
    [filteredPhysicalItems],
  );
  const configurationFamilies = useMemo(() => {
    const configurationsByFamily = new Map<
      string,
      SupplierOrderCatalogConfiguration[]
    >();

    filteredConfigurations.forEach((configuration) => {
      const familyLabel = getServoFamilyLabel(
        configuration.servoModel,
        configuration.servoDescription,
      );
      const configurations =
        configurationsByFamily.get(familyLabel) ?? [];
      configurations.push(configuration);
      configurationsByFamily.set(familyLabel, configurations);
    });

    return Array.from(
      configurationsByFamily,
      ([label, configurations]) => ({
        label,
        configurations: configurations.sort((first, second) =>
          compareText(first.description, second.description),
        ),
      }),
    ).sort((first, second) => compareText(first.label, second.label));
  }, [filteredConfigurations]);

  function toggleCatalogGroup(group: CatalogGroup) {
    setOpenCatalogGroup((current) => (current === group ? null : group));
  }

  function toggleConfigurationFamily(family: string) {
    setOpenConfigurationFamilies((current) => {
      const next = new Set(current);
      if (next.has(family)) {
        next.delete(family);
      } else {
        next.add(family);
      }
      return next;
    });
  }

  function markChanged() {
    if (reloadRequired) return;
    idempotencyKeyRef.current = null;
    setError(null);
  }

  function updateLine(localId: string, patch: Partial<DraftLine>) {
    markChanged();
    setLines((current) =>
      current.map((line) =>
        line.localId === localId ? { ...line, ...patch } : line,
      ),
    );
  }

  function removeLine(localId: string) {
    markChanged();
    setLines((current) =>
      current.filter(
        (line) => line.localId !== localId || line.identityLocked,
      ),
    );
  }

  function addPhysicalItem(item: SupplierOrderCatalogPhysicalItem) {
    const identity = `ITEM:${item.itemId}`;
    if (lineIdentities.has(identity)) {
      setError(`${item.code} já está no pedido.`);
      return;
    }

    markChanged();
    setLines((current) => [
      ...current,
      {
        localId: crypto.randomUUID(),
        existingId: null,
        kind: "ITEM",
        itemId: item.itemId,
        configurationId: null,
        commercialCodeId: null,
        code: item.code,
        description: item.description,
        imageUrl: item.imageUrl,
        compatibleKitImages: item.compatibleKitImages,
        model: item.model,
        typeLabel: orderItemTypeLabels[item.itemType],
        quantity: 1,
        notes: "",
        pickedQuantity: 0,
        stockedQuantity: 0,
        readyQuantity: 0,
        cancelledQuantity: 0,
        identityLocked: false,
      },
    ]);
  }

  function selectedAliasFor(
    configuration: SupplierOrderCatalogConfiguration,
  ) {
    const selectedId = selectedAliases[configuration.configurationId];
    return (
      configuration.aliases.find((alias) => alias.id === selectedId) ??
      configuration.aliases[0] ??
      null
    );
  }

  function addConfiguration(
    configuration: SupplierOrderCatalogConfiguration,
  ) {
    const selectedAlias = selectedAliasFor(configuration);
    const identity = `CONFIGURATION:${configuration.configurationId}:${
      selectedAlias?.id ?? "NONE"
    }`;

    if (lineIdentities.has(identity)) {
      setError(
        `${selectedAlias?.code ?? configuration.description} já está no pedido.`,
      );
      return;
    }

    markChanged();
    setLines((current) => [
      ...current,
      {
        localId: crypto.randomUUID(),
        existingId: null,
        kind: "COMMERCIAL_CONFIGURATION",
        itemId: null,
        configurationId: configuration.configurationId,
        commercialCodeId: selectedAlias?.id ?? null,
        code:
          selectedAlias?.code ??
          `${configuration.servoCode} + ${configuration.installationKitCode}`,
        description: configuration.description,
        imageUrl: configuration.imageUrl,
        compatibleKitImages: [],
        model: configuration.servoModel,
        typeLabel: customerFacingInventoryLabels.completeServoKit,
        quantity: 1,
        notes: "",
        pickedQuantity: 0,
        stockedQuantity: 0,
        readyQuantity: 0,
        cancelledQuantity: 0,
        identityLocked: false,
      },
    ]);
  }

  function buildPayloadLines(): SupplierOrderLineInput[] | null {
    return buildSupplierOrderFormLines(lines);
  }

  function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (isPending || reloadRequired) return;
    setError(null);
    const normalizedNumber = negotiationNumber.trim();
    const normalizedNotes = notes.trim();
    const payloadLines = buildPayloadLines();

    if (!normalizedNumber || normalizedNumber.length > 120) {
      setError("Informe o Nº do pedido com até 120 caracteres.");
      return;
    }

    if (!/^[0-9]+$/.test(normalizedNumber)) {
      setError("Informe somente números no Nº do Pedido.");
      return;
    }

    if (!orderDate) {
      setError("Informe a data do pedido.");
      return;
    }

    if (normalizedNotes.length > 2_000) {
      setError("As observações devem ter no máximo 2.000 caracteres.");
      return;
    }

    if (!payloadLines) {
      setError(
        "Adicione ao menos um item e revise quantidades e observações.",
      );
      return;
    }

    const idempotencyKey =
      idempotencyKeyRef.current ?? crypto.randomUUID();
    idempotencyKeyRef.current = idempotencyKey;
    const sharedInput: CreateSupplierOrderInput = {
      negotiation_number: normalizedNumber,
      order_date: orderDate,
      notes: normalizedNotes || null,
      lines: payloadLines,
      idempotency_key: idempotencyKey,
    };

    runMutation(async (isCurrentVisit) => {
      const result =
        mode === "EDIT" && order
          ? await updateSupplierOrder({
              ...sharedInput,
              supplier_order_id: order.id,
              expected_updated_at: order.updatedAt,
            } satisfies UpdateSupplierOrderInput)
          : await createSupplierOrder(sharedInput);

      if (!isCurrentVisit()) return;
      if (!result.ok) {
        if (result.stale) {
          setReloadRequired(true);
          setError("Este Pedido mudou depois que foi aberto. Seu rascunho foi mantido. Reabra o Pedido atualizado antes de salvar; nenhuma alteração foi sobrescrita.");
          return;
        }

        setError(result.error);
        return;
      }

      onSaved(
        result.receipt.supplierOrderId,
        mode === "EDIT"
          ? "Pedido atualizado com sucesso."
          : "Pedido criado com sucesso.",
      );
    });
  }

  return (
    <DialogShell
      title={mode === "EDIT" ? "Editar pedido" : "Novo pedido"}
      semanticTransient={false}
      titleId={titleId}
      descriptionId={descriptionId}
      dialogRef={dialogRef}
      isPending={isPending}
      onClose={onClose}
      wide
    >
      <form
        onSubmit={handleSubmit}
        className="flex min-h-0 flex-1 flex-col"
      >
        <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-3 pt-3 pb-6 sm:p-5">
          <p
            id={descriptionId}
            className="text-sm leading-6 font-semibold text-text-muted"
          >
            Pedido e retirada acompanham a negociação com o fornecedor. Esta
            operação não movimenta estoque.
          </p>

          <div className="mt-4 grid gap-3 md:grid-cols-3">
            <label className="md:col-span-1">
              <span className="mb-1.5 block text-xs font-black tracking-wide text-text-primary uppercase">
                Nº do pedido / Negociação
              </span>
              <input
                ref={firstInputRef}
                type="text"
                inputMode="numeric"
                pattern="[0-9]+"
                required
                maxLength={120}
                disabled={isPending}
                value={negotiationNumber}
                onChange={(event) => {
                  markChanged();
                  setNegotiationNumber(event.target.value);
                }}
                className="nk-focus h-12 w-full rounded-xl border border-border-neutral bg-white px-3 text-sm font-bold text-text-primary disabled:bg-slate-100"
              />
            </label>
            <label>
              <span className="mb-1.5 block text-xs font-black tracking-wide text-text-primary uppercase">
                Data do pedido
              </span>
              <input
                type="date"
                required
                disabled={isPending}
                value={orderDate}
                onChange={(event) => {
                  markChanged();
                  setOrderDate(event.target.value);
                }}
                className="nk-focus h-12 w-full rounded-xl border border-border-neutral bg-white px-3 text-sm font-bold text-text-primary disabled:bg-slate-100"
              />
            </label>
            <label>
              <span className="mb-1.5 block text-xs font-black tracking-wide text-text-primary uppercase">
                Observações
              </span>
              <input
                type="text"
                maxLength={2_000}
                disabled={isPending}
                value={notes}
                onChange={(event) => {
                  markChanged();
                  setNotes(event.target.value);
                }}
                placeholder="Opcional"
                className="nk-focus h-12 w-full rounded-xl border border-border-neutral bg-white px-3 text-sm font-semibold text-text-primary disabled:bg-slate-100"
              />
            </label>
          </div>

          <section
            className="order-2 mt-5"
            aria-labelledby={`${titleId}-lines`}
          >
            <div className="flex items-end justify-between gap-3">
              <div>
                <h3
                  id={`${titleId}-lines`}
                  className="text-lg font-black text-text-primary"
                >
                  Itens do pedido
                </h3>
                <p className="text-xs font-semibold text-text-muted">
                  Quantidade solicitada por item ou Servo com kit.
                </p>
              </div>
              <span className="rounded-full bg-app-background px-3 py-1 text-xs font-black text-text-muted">
                {quantityFormatter.format(lines.length)} tipos
              </span>
            </div>

            <div className="mt-3">
              {lines.length === 0 ? (
                <p className="rounded-xl border border-dashed border-border-neutral bg-white px-3 py-4 text-center text-sm font-semibold text-text-muted sm:hidden">
                  Nenhum item adicionado.
                </p>
              ) : (
                <div className="divide-y divide-border-neutral overflow-hidden rounded-xl border border-border-neutral bg-white sm:hidden">
                  {lines.map((line) => {
                    const minimum = Math.max(
                      1,
                      line.pickedQuantity + line.cancelledQuantity,
                      line.readyQuantity + line.cancelledQuantity,
                    );

                    return (
                      <article key={line.localId} className="p-2.5">
                        <div className="flex items-center gap-2">
                          <strong className="font-mono text-sm font-black text-text-primary">
                            {line.code}
                          </strong>
                          <OrderItemImageButton
                            code={line.code}
                            imageUrl={line.imageUrl}
                            compatibleKitImages={
                              line.compatibleKitImages
                            }
                          />
                          <span className="ml-auto rounded-full bg-app-background px-2 py-0.5 text-[0.6rem] font-black text-text-muted uppercase">
                            {line.typeLabel}
                          </span>
                        </div>
                        <p className="mt-1 break-words text-xs leading-4 font-semibold text-text-primary">
                          {line.description}
                          {line.model &&
                          !normalizeSearch(line.description).includes(
                            normalizeSearch(line.model),
                          )
                            ? ` · ${line.model}`
                            : ""}
                        </p>
                        <label className="mt-2 block">
                          <span className="sr-only">
                            Observação de {line.code}
                          </span>
                          <input
                            type="text"
                            maxLength={1_000}
                            disabled={isPending}
                            value={line.notes}
                            onChange={(event) =>
                              updateLine(line.localId, {
                                notes: event.target.value,
                              })
                            }
                            placeholder="Observação opcional"
                            className="nk-focus h-9 w-full rounded-lg border border-border-neutral px-2.5 text-xs font-semibold text-text-primary disabled:bg-slate-100"
                          />
                        </label>
                        <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
                          <div>
                            <span className="mr-2 text-[0.65rem] font-black text-text-muted uppercase">
                              Qtd.
                            </span>
                            <CompactQuantityControl
                              label={`Quantidade de ${line.code}`}
                              minimum={minimum}
                              maximum={maximumInteger}
                              value={line.quantity}
                              disabled={isPending}
                              onChange={(quantity) =>
                                updateLine(line.localId, { quantity })
                              }
                            />
                          </div>
                          {line.identityLocked ? (
                            <span className="text-xs font-bold text-sky-900">
                              Movimentada
                            </span>
                          ) : (
                            <button
                              type="button"
                              aria-label={`Remover ${line.code}`}
                              disabled={isPending}
                              onClick={() => removeLine(line.localId)}
                              className="nk-focus inline-flex min-h-9 items-center gap-1 rounded-lg border border-red-200 px-2.5 text-xs font-black text-red-800 disabled:opacity-50"
                            >
                              <TrashIcon className="size-4" />
                              Remover
                            </button>
                          )}
                        </div>
                      </article>
                    );
                  })}
                </div>
              )}

              <div className="hidden max-w-full overflow-x-auto rounded-xl border border-border-neutral bg-white sm:block">
              <table className="w-full min-w-[760px] border-collapse text-left">
                <thead className="bg-brand-charcoal text-white">
                  <tr>
                    {["Código", "Descrição", "Quantidade", "Tipo", "Ações"].map(
                      (heading) => (
                        <th
                          key={heading}
                          scope="col"
                          className="px-3 py-2.5 text-xs font-black tracking-wide uppercase"
                        >
                          {heading}
                        </th>
                      ),
                    )}
                  </tr>
                </thead>
                <tbody>
                  {lines.length === 0 ? (
                    <tr>
                      <td
                        colSpan={5}
                        className="px-4 py-6 text-center text-sm font-semibold text-text-muted"
                      >
                        Nenhum item adicionado.
                      </td>
                    </tr>
                  ) : (
                    lines.map((line) => {
                      const minimum = Math.max(
                        1,
                        line.pickedQuantity + line.cancelledQuantity,
                        line.readyQuantity + line.cancelledQuantity,
                      );

                      return (
                        <tr
                          key={line.localId}
                          className="border-t border-border-neutral align-middle"
                        >
                          <td className="px-3 py-2.5">
                            <div className="flex items-center gap-2">
                              <span className="font-mono text-sm font-black text-text-primary">
                                {line.code}
                              </span>
                              <OrderItemImageButton
                                code={line.code}
                                imageUrl={line.imageUrl}
                                compatibleKitImages={
                                  line.compatibleKitImages
                                }
                              />
                            </div>
                          </td>
                          <td className="min-w-64 px-3 py-2.5">
                            <p className="text-sm font-semibold text-text-primary">
                              {line.description}
                              {line.model &&
                              !normalizeSearch(line.description).includes(
                                normalizeSearch(line.model),
                              )
                                ? ` · ${line.model}`
                                : ""}
                            </p>
                            <label className="mt-1.5 block">
                              <span className="sr-only">
                                Observação de {line.code}
                              </span>
                              <input
                                type="text"
                                maxLength={1_000}
                                disabled={isPending}
                                value={line.notes}
                                onChange={(event) =>
                                  updateLine(line.localId, {
                                    notes: event.target.value,
                                  })
                                }
                                placeholder="Observação opcional"
                                className="nk-focus h-9 w-full rounded-lg border border-border-neutral px-2.5 text-xs font-semibold text-text-primary disabled:bg-slate-100"
                              />
                            </label>
                          </td>
                          <td className="px-3 py-2.5">
                            <QuantityControl
                              label={`Quantidade de ${line.code}`}
                              minimum={minimum}
                              maximum={maximumInteger}
                              value={line.quantity}
                              disabled={isPending}
                              onChange={(quantity) =>
                                updateLine(line.localId, { quantity })
                              }
                            />
                            {minimum > 1 ? (
                              <p className="mt-1 text-[0.68rem] font-semibold text-text-muted">
                                Mínimo: {quantityFormatter.format(minimum)}
                              </p>
                            ) : null}
                          </td>
                          <td className="px-3 py-2.5">
                            <span className="rounded-full bg-app-background px-2 py-1 text-[0.65rem] font-black text-text-muted uppercase">
                              {line.typeLabel}
                            </span>
                          </td>
                          <td className="px-3 py-2.5">
                            {line.identityLocked ? (
                              <span className="text-xs font-bold text-sky-900">
                                Movimentada
                              </span>
                            ) : (
                              <button
                                type="button"
                                aria-label={`Remover ${line.code}`}
                                disabled={isPending}
                                onClick={() => removeLine(line.localId)}
                                className="nk-focus inline-flex min-h-11 items-center gap-1.5 rounded-xl border border-red-200 px-3 text-xs font-black text-red-800 transition hover:bg-red-50 disabled:opacity-50"
                              >
                                <TrashIcon className="size-4" />
                                Remover
                              </button>
                            )}
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
              </div>
            </div>
          </section>

          <section
            className="order-1 mt-5 rounded-2xl border border-border-neutral bg-app-background p-3 sm:p-4"
            aria-labelledby={`${titleId}-catalog`}
          >
            <h3
              id={`${titleId}-catalog`}
              className="text-lg font-black text-text-primary"
            >
              Adicionar do catálogo
            </h3>
            <div className="relative mt-3">
              <SearchIcon className="pointer-events-none absolute top-1/2 left-3 size-5 -translate-y-1/2 text-text-muted" />
              <input
                type="search"
                value={catalogSearch}
                disabled={isPending}
                onChange={(event) => setCatalogSearch(event.target.value)}
                placeholder="Código, descrição, modelo, alias ou kit..."
                className="nk-focus h-12 w-full rounded-xl border border-border-neutral bg-white pr-3 pl-10 text-sm font-semibold text-text-primary disabled:bg-slate-100"
              />
            </div>

            <div className="mt-3 space-y-2">
              <section className="overflow-hidden rounded-xl border border-violet-200 bg-white">
                <button
                  type="button"
                  aria-expanded={
                    openCatalogGroup === "CONFIGURATIONS" ||
                    (hasCatalogSearch &&
                      filteredConfigurations.length > 0)
                  }
                  aria-controls={`${titleId}-catalog-configurations`}
                  onClick={() => toggleCatalogGroup("CONFIGURATIONS")}
                  className="nk-focus flex min-h-12 w-full items-center justify-between gap-3 px-3 text-left"
                >
                  <span>
                    <span className="block text-sm font-black text-text-primary">
                      Servos com kit
                    </span>
                    <span className="text-xs font-semibold text-text-muted">
                      {quantityFormatter.format(filteredConfigurations.length)}{" "}
                      configurações físicas
                    </span>
                  </span>
                  <ChevronDownIcon
                    className={`size-5 shrink-0 transition ${
                      openCatalogGroup === "CONFIGURATIONS" ||
                      (hasCatalogSearch &&
                        filteredConfigurations.length > 0)
                        ? "rotate-180"
                        : ""
                    }`}
                  />
                </button>
                {openCatalogGroup === "CONFIGURATIONS" ||
                (hasCatalogSearch &&
                  filteredConfigurations.length > 0) ? (
                  <div
                    id={`${titleId}-catalog-configurations`}
                    className="border-t border-violet-200 bg-violet-50/40 p-2"
                  >
                    {configurationFamilies.length === 0 ? (
                      <p className="rounded-lg bg-white p-3 text-sm font-semibold text-text-muted">
                        Nenhum Servo com kit encontrado.
                      </p>
                    ) : (
                      <div className="space-y-2">
                        {configurationFamilies.map((family, familyIndex) => {
                          const isFamilyOpen =
                            hasCatalogSearch ||
                            openConfigurationFamilies.has(family.label);
                          const familyId = `${titleId}-configuration-family-${familyIndex}`;

                          return (
                            <section
                              key={family.label}
                              className="overflow-hidden rounded-lg border border-violet-200 bg-white"
                            >
                              <button
                                type="button"
                                aria-expanded={isFamilyOpen}
                                aria-controls={familyId}
                                onClick={() =>
                                  toggleConfigurationFamily(family.label)
                                }
                                className="nk-focus flex min-h-11 w-full items-center justify-between gap-3 px-3 text-left"
                              >
                                <span className="text-sm font-black text-text-primary">
                                  {family.label}
                                </span>
                                <span className="flex items-center gap-2 text-xs font-bold text-text-muted">
                                  {quantityFormatter.format(
                                    family.configurations.length,
                                  )}
                                  <ChevronDownIcon
                                    className={`size-4 transition ${
                                      isFamilyOpen ? "rotate-180" : ""
                                    }`}
                                  />
                                </span>
                              </button>
                              {isFamilyOpen ? (
                                <div
                                  id={familyId}
                                  className="max-w-full overflow-x-auto border-t border-violet-100"
                                >
                                  <div className="divide-y divide-violet-100 sm:hidden">
                                    {family.configurations.map(
                                      (configuration) => {
                                        const selectedAlias =
                                          selectedAliasFor(configuration);
                                        const identity = `CONFIGURATION:${
                                          configuration.configurationId
                                        }:${selectedAlias?.id ?? "NONE"}`;
                                        const added =
                                          lineIdentities.has(identity);
                                        const displayedCode =
                                          selectedAlias?.code ??
                                          configuration.aliases[0]?.code ??
                                          configuration.description;

                                        return (
                                          <article
                                            key={
                                              configuration.configurationId
                                            }
                                            className="p-2.5"
                                          >
                                            <p className="text-sm font-black text-text-primary">
                                              {configuration.description}
                                            </p>
                                            <p className="mt-0.5 text-xs font-semibold text-text-muted">
                                              Servo{" "}
                                              {configuration.servoCode} ·{" "}
                                              {
                                                configuration.installationKitCode
                                              }
                                            </p>
                                            <div className="mt-2 flex flex-wrap items-center gap-2">
                                              {configuration.aliases.length >
                                              0 ? (
                                                <select
                                                  aria-label={`Código comercial de ${configuration.description}`}
                                                  value={
                                                    selectedAlias?.id ??
                                                    configuration.aliases[0]
                                                      ?.id
                                                  }
                                                  disabled={isPending}
                                                  onChange={(event) => {
                                                    setSelectedAliases(
                                                      (current) => ({
                                                        ...current,
                                                        [configuration.configurationId]:
                                                          event.target.value,
                                                      }),
                                                    );
                                                    setError(null);
                                                  }}
                                                  className="nk-focus h-10 min-w-24 flex-1 rounded-lg border border-violet-200 bg-white px-2 font-mono text-sm font-black text-text-primary"
                                                >
                                                  {configuration.aliases.map(
                                                    (alias) => (
                                                      <option
                                                        key={alias.id}
                                                        value={alias.id}
                                                      >
                                                        {alias.code}
                                                      </option>
                                                    ),
                                                  )}
                                                </select>
                                              ) : (
                                                <span className="text-xs font-semibold text-text-muted">
                                                  Sem código ativo
                                                </span>
                                              )}
                                              {configuration.imageUrl ? (
                                                <CommercialConfigurationImage
                                                  commercialCodes={[
                                                    displayedCode,
                                                  ]}
                                                  imageUrl={
                                                    configuration.imageUrl
                                                  }
                                                  triggerVariant="icon-button"
                                                />
                                              ) : null}
                                              <button
                                                type="button"
                                                disabled={
                                                  isPending || added
                                                }
                                                onClick={() =>
                                                  addConfiguration(
                                                    configuration,
                                                  )
                                                }
                                                aria-label={`Adicionar ${displayedCode}`}
                                                className="nk-focus inline-flex min-h-10 items-center gap-1 rounded-lg bg-violet-800 px-3 text-xs font-black text-white disabled:cursor-not-allowed disabled:bg-slate-300 disabled:text-slate-600"
                                              >
                                                {added ? (
                                                  <CheckIcon className="size-4" />
                                                ) : (
                                                  <PlusIcon className="size-4" />
                                                )}
                                                {added
                                                  ? "Adicionada"
                                                  : "Adicionar"}
                                              </button>
                                            </div>
                                          </article>
                                        );
                                      },
                                    )}
                                  </div>

                                  <table className="hidden w-full min-w-[640px] border-collapse text-left sm:table">
                                    <thead className="bg-violet-100/70">
                                      <tr>
                                        <th
                                          scope="col"
                                          className="px-3 py-2 text-[0.68rem] font-black uppercase"
                                        >
                                          Configuração física
                                        </th>
                                        <th
                                          scope="col"
                                          className="px-3 py-2 text-[0.68rem] font-black uppercase"
                                        >
                                          Código comercial
                                        </th>
                                        <th
                                          scope="col"
                                          className="px-3 py-2 text-[0.68rem] font-black uppercase"
                                        >
                                          Ação
                                        </th>
                                      </tr>
                                    </thead>
                                    <tbody>
                                      {family.configurations.map(
                                        (configuration) => {
                                          const selectedAlias =
                                            selectedAliasFor(configuration);
                                          const identity = `CONFIGURATION:${
                                            configuration.configurationId
                                          }:${selectedAlias?.id ?? "NONE"}`;
                                          const added =
                                            lineIdentities.has(identity);

                                          return (
                                            <tr
                                              key={
                                                configuration.configurationId
                                              }
                                              className="border-t border-violet-100"
                                            >
                                              <td className="px-3 py-2.5">
                                                <p className="text-sm font-black text-text-primary">
                                                  {
                                                    configuration.description
                                                  }
                                                </p>
                                                <p className="text-xs font-semibold text-text-muted">
                                                  Servo{" "}
                                                  {configuration.servoCode} +{" "}
                                                  {
                                                    configuration.installationKitCode
                                                  }
                                                </p>
                                              </td>
                                              <td className="px-3 py-2.5">
                                                <div className="flex items-center gap-2">
                                                  {configuration.aliases
                                                    .length > 0 ? (
                                                    <select
                                                      aria-label={`Código comercial de ${configuration.description}`}
                                                      value={
                                                        selectedAlias?.id ??
                                                        configuration
                                                          .aliases[0]?.id
                                                      }
                                                      disabled={isPending}
                                                      onChange={(event) => {
                                                        setSelectedAliases(
                                                          (current) => ({
                                                            ...current,
                                                            [configuration.configurationId]:
                                                              event.target
                                                                .value,
                                                          }),
                                                        );
                                                        setError(null);
                                                      }}
                                                      className="nk-focus h-10 min-w-28 rounded-lg border border-violet-200 bg-white px-2 font-mono text-sm font-black text-text-primary"
                                                    >
                                                      {configuration.aliases.map(
                                                        (alias) => (
                                                          <option
                                                            key={alias.id}
                                                            value={alias.id}
                                                          >
                                                            {alias.code}
                                                          </option>
                                                        ),
                                                      )}
                                                    </select>
                                                  ) : (
                                                    <span className="text-xs font-semibold text-text-muted">
                                                      Sem código ativo
                                                    </span>
                                                  )}
                                                  {configuration.imageUrl ? (
                                                    <CommercialConfigurationImage
                                                      commercialCodes={[
                                                        selectedAlias?.code ??
                                                          configuration
                                                            .aliases[0]
                                                            ?.code ??
                                                          configuration.description,
                                                      ]}
                                                      imageUrl={
                                                        configuration.imageUrl
                                                      }
                                                      triggerVariant="icon-button"
                                                    />
                                                  ) : null}
                                                </div>
                                              </td>
                                              <td className="px-3 py-2.5">
                                                <button
                                                  type="button"
                                                  disabled={
                                                    isPending || added
                                                  }
                                                  onClick={() =>
                                                    addConfiguration(
                                                      configuration,
                                                    )
                                                  }
                                                  className="nk-focus inline-flex min-h-11 items-center gap-1 rounded-xl bg-violet-800 px-3 text-xs font-black text-white transition hover:bg-violet-700 disabled:cursor-not-allowed disabled:bg-slate-300 disabled:text-slate-600"
                                                >
                                                  {added ? (
                                                    <CheckIcon className="size-4" />
                                                  ) : (
                                                    <PlusIcon className="size-4" />
                                                  )}
                                                  {added
                                                    ? "Adicionada"
                                                    : "Adicionar"}
                                                </button>
                                              </td>
                                            </tr>
                                          );
                                        },
                                      )}
                                    </tbody>
                                  </table>
                                </div>
                              ) : null}
                            </section>
                          );
                        })}
                      </div>
                    )}
                  </div>
                ) : null}
              </section>

              {physicalCatalogGroups.map((group, groupIndex) => {
                const isOpen =
                  openCatalogGroup === group.id ||
                  (hasCatalogSearch && group.items.length > 0);
                const groupId = `${titleId}-catalog-physical-${groupIndex}`;

                return (
                  <section
                    key={group.id}
                    className="overflow-hidden rounded-xl border border-border-neutral bg-white"
                  >
                    <button
                      type="button"
                      aria-expanded={isOpen}
                      aria-controls={groupId}
                      onClick={() => toggleCatalogGroup(group.id)}
                      className="nk-focus flex min-h-12 w-full items-center justify-between gap-3 px-3 text-left"
                    >
                      <span>
                        <span className="block text-sm font-black text-text-primary">
                          {group.label}
                        </span>
                        <span className="text-xs font-semibold text-text-muted">
                          {quantityFormatter.format(group.items.length)} itens
                        </span>
                      </span>
                      <ChevronDownIcon
                        className={`size-5 shrink-0 transition ${
                          isOpen ? "rotate-180" : ""
                        }`}
                      />
                    </button>
                    {isOpen ? (
                      <div
                        id={groupId}
                        className="max-w-full overflow-x-auto border-t border-border-neutral"
                      >
                        <div className="divide-y divide-border-neutral sm:hidden">
                          {group.items.length === 0 ? (
                            <p className="p-3 text-sm font-semibold text-text-muted">
                              Nenhum item encontrado.
                            </p>
                          ) : (
                            group.items.map((item) => {
                              const added = lineIdentities.has(
                                `ITEM:${item.itemId}`,
                              );

                              return (
                                <article key={item.itemId} className="p-2.5">
                                  <div className="flex items-center gap-2">
                                    <strong className="font-mono text-sm font-black text-text-primary">
                                      {item.code}
                                    </strong>
                                    <OrderItemImageButton
                                      code={item.code}
                                      imageUrl={item.imageUrl}
                                      compatibleKitImages={
                                        item.compatibleKitImages
                                      }
                                    />
                                  </div>
                                  <p className="mt-1 break-words text-xs leading-4 font-semibold text-text-primary">
                                    {item.description}
                                  </p>
                                  {item.model &&
                                  !normalizeSearch(item.description).includes(
                                    normalizeSearch(item.model),
                                  ) ? (
                                    <p className="text-xs font-semibold text-text-muted">
                                      {item.model}
                                    </p>
                                  ) : null}
                                  <button
                                    type="button"
                                    disabled={isPending || added}
                                    onClick={() => addPhysicalItem(item)}
                                    aria-label={`Adicionar ${item.code}`}
                                    className="nk-focus mt-2 inline-flex min-h-10 items-center gap-1 rounded-lg bg-brand-charcoal px-3 text-xs font-black text-white disabled:cursor-not-allowed disabled:bg-slate-300 disabled:text-slate-600"
                                  >
                                    {added ? (
                                      <CheckIcon className="size-4" />
                                    ) : (
                                      <PlusIcon className="size-4" />
                                    )}
                                    {added ? "Adicionado" : "Adicionar"}
                                  </button>
                                </article>
                              );
                            })
                          )}
                        </div>

                        <table className="hidden w-full min-w-[560px] border-collapse text-left sm:table">
                          <thead className="bg-app-background">
                            <tr>
                              <th
                                scope="col"
                                className="px-3 py-2 text-[0.68rem] font-black uppercase"
                              >
                                Código
                              </th>
                              <th
                                scope="col"
                                className="px-3 py-2 text-[0.68rem] font-black uppercase"
                              >
                                Descrição
                              </th>
                              <th
                                scope="col"
                                className="px-3 py-2 text-[0.68rem] font-black uppercase"
                              >
                                Ação
                              </th>
                            </tr>
                          </thead>
                          <tbody>
                            {group.items.length === 0 ? (
                              <tr>
                                <td
                                  colSpan={3}
                                  className="px-3 py-5 text-center text-sm font-semibold text-text-muted"
                                >
                                  Nenhum item encontrado.
                                </td>
                              </tr>
                            ) : (
                              group.items.map((item) => {
                                const added = lineIdentities.has(
                                  `ITEM:${item.itemId}`,
                                );

                                return (
                                  <tr
                                    key={item.itemId}
                                    className="border-t border-border-neutral"
                                  >
                                    <td className="px-3 py-2.5">
                                      <div className="flex items-center gap-2">
                                        <span className="font-mono text-sm font-black text-text-primary">
                                          {item.code}
                                        </span>
                                        <OrderItemImageButton
                                          code={item.code}
                                          imageUrl={item.imageUrl}
                                          compatibleKitImages={
                                            item.compatibleKitImages
                                          }
                                        />
                                      </div>
                                    </td>
                                    <td className="px-3 py-2.5">
                                      <p className="text-sm font-semibold text-text-primary">
                                        {item.description}
                                      </p>
                                      {item.model &&
                                      !normalizeSearch(
                                        item.description,
                                      ).includes(
                                        normalizeSearch(item.model),
                                      ) ? (
                                        <p className="text-xs font-semibold text-text-muted">
                                          {item.model}
                                        </p>
                                      ) : null}
                                    </td>
                                    <td className="px-3 py-2.5">
                                      <button
                                        type="button"
                                        disabled={isPending || added}
                                        onClick={() =>
                                          addPhysicalItem(item)
                                        }
                                        aria-label={`Adicionar ${item.code}`}
                                        className="nk-focus inline-flex min-h-11 items-center gap-1 rounded-xl bg-brand-charcoal px-3 text-xs font-black text-white transition hover:bg-brand-charcoal-soft disabled:cursor-not-allowed disabled:bg-slate-300 disabled:text-slate-600"
                                      >
                                        {added ? (
                                          <CheckIcon className="size-4" />
                                        ) : (
                                          <PlusIcon className="size-4" />
                                        )}
                                        {added
                                          ? "Adicionado"
                                          : "Adicionar"}
                                      </button>
                                    </td>
                                  </tr>
                                );
                              })
                            )}
                          </tbody>
                        </table>
                      </div>
                    ) : null}
                  </section>
                );
              })}
            </div>
          </section>

          {error ? (
            <p
              role="alert"
              className="order-3 mt-4 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm font-semibold text-red-900"
            >
              {error}
              {mode === "EDIT" ? (
                <button type="button" disabled={isPending} onClick={() => onStale("Pedido recarregado. Confira os dados antes de editar novamente.")}
                  className="nk-focus mt-2 block min-h-11 rounded-lg border border-red-200 px-3 text-sm font-bold">
                  Reabrir Pedido atualizado
                </button>
              ) : null}
            </p>
          ) : null}
        </div>

        <div className="flex shrink-0 flex-col-reverse gap-2 border-t border-border-neutral bg-white p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:flex-row sm:justify-end sm:p-4">
          <button
            type="button"
            disabled={isPending}
            onClick={onClose}
            className="nk-focus min-h-12 rounded-xl border border-border-neutral px-5 text-sm font-black text-text-primary transition hover:bg-app-background disabled:opacity-50"
          >
            Voltar
          </button>
          <button
            type="submit"
            disabled={isPending || reloadRequired}
            className="nk-focus min-h-12 rounded-xl bg-brand-charcoal px-5 text-sm font-black text-white transition hover:bg-brand-charcoal-soft disabled:cursor-wait disabled:opacity-60"
          >
            {isPending
              ? "Salvando..."
              : mode === "EDIT"
                ? "Salvar alterações"
                : "Criar pedido"}
          </button>
        </div>
      </form>
    </DialogShell>
  );
}

function ConfirmationDialog({
  kind,
  onClose,
  onStale,
  onSuccess,
  order,
}: {
  kind: ConfirmationKind;
  onClose: () => void;
  onStale: (message: string) => void;
  onSuccess: (message: string, receipt: SupplierOrderReceipt) => void;
  order: SupplierOrderSummary;
}) {
  const titleId = useId();
  const descriptionId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  const confirmButtonRef = useRef<HTMLButtonElement>(null);
  const idempotencyKeyRef = useRef<string | null>(null);
  const attemptSequenceRef = useRef(0);
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();
  const runMutation = useRouteMutation(startTransition);
  const isCancellation = kind !== "MARK_ALL";
  const markAllQuantity = order.readyWaitingPickupQuantity;
  const title =
    kind === "MARK_ALL"
      ? "Retirar prontos"
      : kind === "CANCEL"
        ? "Excluir pedido"
        : "Excluir saldo restante";

  // Focus the confirm button: the note is optional, so no keyboard pops up.
  useAccessibleDialog(dialogRef, confirmButtonRef, isPending, onClose);

  useEffect(
    () => () => {
      attemptSequenceRef.current += 1;
    },
    [],
  );

  function handleConfirm() {
    setError(null);
    const normalizedReason = reason.trim();

    if (isCancellation && normalizedReason.length > 500) {
      setError("A observação deve ter no máximo 500 caracteres.");
      return;
    }

    const idempotencyKey =
      idempotencyKeyRef.current ?? crypto.randomUUID();
    idempotencyKeyRef.current = idempotencyKey;
    const attemptSequence = ++attemptSequenceRef.current;

    runMutation(async (isCurrentVisit) => {
      await runSupplierOrderConfirmationMutation({
        supplierOrder: order,
        idempotencyKey,
        isCurrentAttempt: () =>
          isCurrentVisit() && attemptSequence === attemptSequenceRef.current,
        execute: ({ expected_updated_at, idempotency_key }) =>
          kind === "MARK_ALL"
            ? markSupplierOrderAllPicked({
                supplier_order_id: order.id,
                description: null,
                expected_updated_at,
                idempotency_key,
              })
            : kind === "CANCEL"
              ? cancelSupplierOrder({
                  supplier_order_id: order.id,
                  cancellation_note: normalizedReason,
                  expected_updated_at,
                  idempotency_key,
                })
              : cancelSupplierOrderRemaining({
                  supplier_order_id: order.id,
                  cancellation_note: normalizedReason,
                  expected_updated_at,
                  idempotency_key,
                }),
        clearAttempt: () => {
          idempotencyKeyRef.current = null;
        },
        closeConfirmation: onClose,
        onStale,
        onError: setError,
        onSuccess: (receipt) => {
          onSuccess(
            kind === "MARK_ALL"
              ? receipt.automaticStockEntry
                ? `${quantityFormatter.format(receipt.automaticStockEntry.quantity)} unidades foram retiradas e adicionadas automaticamente ao estoque.`
                : "As quantidades prontas foram retiradas. Confira a atualização do estoque."
              : kind === "CANCEL"
                ? "Pedido excluído das listas ativas e mantido no histórico."
                : "Saldo restante excluído das listas ativas e mantido no histórico.",
            receipt,
          );
        },
      });
    });
  }

  return (
    <DialogShell
      title={title}
      titleId={titleId}
      descriptionId={descriptionId}
      dialogRef={dialogRef}
      isPending={isPending}
      onClose={onClose}
    >
      <div className="overflow-y-auto p-5">
        <p
          id={descriptionId}
          className="text-sm leading-6 font-semibold text-text-muted"
        >
          {kind === "MARK_ALL"
            ? `${quantityFormatter.format(markAllQuantity)} ${markAllQuantity === 1 ? "unidade pronta será retirada" : "unidades prontas serão retiradas"}. As novas unidades entrarão automaticamente no Estoque.`
            : kind === "CANCEL"
              ? "Este pedido será removido das listas ativas e mantido no histórico. As quantidades ainda intocadas serão canceladas."
              : "Este saldo restante será removido das listas ativas e mantido no histórico. As quantidades já retiradas serão preservadas."}
        </p>
        <p
          className={`mt-3 rounded-xl border px-4 py-3 text-sm font-black ${
            kind === "MARK_ALL"
              ? "border-emerald-200 bg-emerald-50 text-emerald-950"
              : "border-amber-200 bg-amber-50 text-amber-950"
          }`}
        >
          {kind === "MARK_ALL"
            ? `Entrada automática no estoque: +${quantityFormatter.format(order.readyWaitingPickupQuantity)}`
            : "Isso não altera o estoque."}
        </p>

        {isCancellation ? (
          <label className="mt-4 block">
            <span className="mb-1.5 block text-sm font-bold text-text-primary">
              Observação{" "}
              <span className="font-semibold text-text-muted">(opcional)</span>
            </span>
            <textarea
              rows={2}
              maxLength={500}
              disabled={isPending}
              value={reason}
              onChange={(event) => {
                setReason(event.target.value);
                idempotencyKeyRef.current = null;
                setError(null);
              }}
              className="nk-focus w-full resize-y rounded-xl border border-border-neutral p-3 text-sm font-semibold text-text-primary disabled:bg-slate-100"
            />
          </label>
        ) : null}

        {error ? (
          <p
            role="alert"
            className="mt-3 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm font-semibold text-red-900"
          >
            {error}
          </p>
        ) : null}
      </div>
      <div className="flex flex-col-reverse gap-2 border-t border-border-neutral p-4 sm:flex-row sm:justify-end">
        <button
          ref={confirmButtonRef}
          type="button"
          disabled={isPending}
          onClick={onClose}
          className="nk-focus min-h-12 rounded-xl border border-border-neutral px-5 text-sm font-black text-text-primary transition hover:bg-app-background disabled:opacity-50"
        >
          Voltar
        </button>
        <button
          type="button"
          disabled={isPending}
          onClick={handleConfirm}
          className={`nk-focus min-h-12 rounded-xl px-5 text-sm font-black text-white transition disabled:cursor-wait disabled:opacity-60 ${
            kind === "MARK_ALL"
              ? "bg-emerald-700 hover:bg-emerald-800"
              : "bg-red-700 hover:bg-red-800"
          }`}
        >
          {isPending ? "Confirmando..." : title}
        </button>
      </div>
    </DialogShell>
  );
}

function FinalizationDialog({
  onClose,
  onStale,
  onSuccess,
  order,
}: {
  onClose: () => void;
  onStale: (message: string) => void;
  onSuccess: () => void;
  order: SupplierOrderSummary;
}) {
  const titleId = useId();
  const descriptionId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  const noteInputRef = useRef<HTMLTextAreaElement>(null);
  const idempotencyKeyRef = useRef<string | null>(null);
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();
  const runMutation = useRouteMutation(startTransition);

  useAccessibleDialog(
    dialogRef,
    noteInputRef,
    isPending,
    onClose,
  );

  function handleConfirm() {
    const normalizedNote = note.trim();

    if (normalizedNote.length > 500) {
      setError("A observação final deve ter no máximo 500 caracteres.");
      return;
    }

    const idempotencyKey =
      idempotencyKeyRef.current ?? crypto.randomUUID();
    idempotencyKeyRef.current = idempotencyKey;
    setError(null);

    runMutation(async (isCurrentVisit) => {
      const result = await finalizeSupplierOrder({
        supplier_order_id: order.id,
        expected_updated_at: order.updatedAt,
        finalization_note: normalizedNote || null,
        idempotency_key: idempotencyKey,
      });

      if (!isCurrentVisit()) return;
      if (!result.ok) {
        if (result.stale) {
          idempotencyKeyRef.current = null;
          onStale(result.error);
          return;
        }

        setError(result.error);
        return;
      }

      idempotencyKeyRef.current = null;
      onSuccess();
    });
  }

  return (
    <DialogShell
      title="Finalizar pedido?"
      titleId={titleId}
      descriptionId={descriptionId}
      dialogRef={dialogRef}
      isPending={isPending}
      onClose={onClose}
    >
      <div className="min-h-0 overflow-y-auto p-4 sm:p-5">
        <p
          id={descriptionId}
          className="text-sm leading-6 font-semibold text-text-muted"
        >
          O pedido será removido de Pedidos ativos e permanecerá disponível no
          Histórico.
        </p>
        <p className="mt-3 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm font-black text-amber-950">
          Isso não altera o estoque.
        </p>
        {order.waitingStockQuantity > 0 ? (
          <p className="mt-3 rounded-xl border border-brand-gold/35 bg-brand-gold-soft/40 px-4 py-3 text-sm font-bold text-text-primary">
            {order.waitingStockQuantity === 1
              ? "1 unidade ainda aguarda entrada no estoque."
              : `${quantityFormatter.format(order.waitingStockQuantity)} unidades ainda aguardam entrada no estoque.`}
          </p>
        ) : null}
        <label className="mt-4 block">
          <span className="mb-1.5 flex items-center justify-between gap-3 text-xs font-black tracking-wide text-text-primary uppercase">
            <span>Observação final (opcional)</span>
            <span className="font-mono text-text-muted normal-case">
              {note.length}/500
            </span>
          </span>
          <textarea
            ref={noteInputRef}
            rows={4}
            maxLength={500}
            disabled={isPending}
            value={note}
            onChange={(event) => {
              setNote(event.target.value);
              idempotencyKeyRef.current = null;
              setError(null);
            }}
            className="nk-focus w-full resize-y rounded-xl border border-border-neutral p-3 text-sm font-semibold text-text-primary disabled:bg-slate-100"
            placeholder="Ex.: retirada concluída no fornecedor."
          />
        </label>
        {error ? (
          <p
            role="alert"
            className="mt-3 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm font-semibold text-red-900"
          >
            {error}
          </p>
        ) : null}
      </div>
      <div className="flex shrink-0 flex-col-reverse gap-2 border-t border-border-neutral bg-white p-4 pb-[max(1rem,env(safe-area-inset-bottom))] sm:flex-row sm:justify-end">
        <button
          type="button"
          disabled={isPending}
          onClick={onClose}
          className="nk-focus min-h-12 rounded-xl border border-border-neutral px-5 text-sm font-black text-text-primary transition hover:bg-app-background disabled:opacity-50"
        >
          Voltar
        </button>
        <button
          type="button"
          disabled={isPending}
          onClick={handleConfirm}
          className="nk-focus min-h-12 rounded-xl bg-emerald-700 px-5 text-sm font-black text-white transition hover:bg-emerald-800 disabled:cursor-wait disabled:opacity-60"
        >
          {isPending ? "Finalizando..." : "Finalizar pedido"}
        </button>
      </div>
    </DialogShell>
  );
}

function StockEntryDialog({
  items,
  onClose,
  onStale,
  onSuccess,
  order,
}: {
  items: SupplierOrderItem[];
  onClose: () => void;
  onStale: (message: string) => void;
  onSuccess: (
    receipt: SupplierOrderStockEntryReceipt,
    message: string,
  ) => void;
  order: SupplierOrderSummary;
}) {
  const titleId = useId();
  const descriptionId = useId();
  const errorId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  const firstControlRef = useRef<HTMLInputElement>(null);
  const idempotencyKeyRef = useRef<string | null>(null);
  const eligibleItems = useMemo(
    () => items.filter((item) => item.waitingStockQuantity > 0),
    [items],
  );
  const [drafts, setDrafts] = useState<Record<string, StockEntryDraft>>(() =>
    Object.fromEntries(
      eligibleItems.map((item) => [
        item.id,
        {
          included: true,
          quantity: item.waitingStockQuantity,
        },
      ]),
    ),
  );
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();
  const runMutation = useRouteMutation(startTransition);

  useAccessibleDialog(
    dialogRef,
    firstControlRef,
    isPending,
    onClose,
  );

  const selectedItems = eligibleItems.filter(
    (item) => drafts[item.id]?.included,
  );
  const selectedLineCount = selectedItems.length;
  const selectedQuantity = selectedItems.reduce(
    (total, item) => total + (drafts[item.id]?.quantity ?? 0),
    0,
  );
  const hasInvalidQuantity = selectedItems.some((item) => {
    const quantity = drafts[item.id]?.quantity;
    return (
      !Number.isInteger(quantity) ||
      quantity < 1 ||
      quantity > item.waitingStockQuantity
    );
  });
  const canSubmit =
    selectedLineCount > 0 &&
    !hasInvalidQuantity &&
    note.length <= 500 &&
    !isPending;

  function invalidateAttempt() {
    idempotencyKeyRef.current = null;
    setError(null);
  }

  function toggleLine(item: SupplierOrderItem, included: boolean) {
    invalidateAttempt();
    setDrafts((current) => ({
      ...current,
      [item.id]: {
        included,
        quantity:
          current[item.id]?.quantity ?? item.waitingStockQuantity,
      },
    }));
  }

  function updateQuantity(item: SupplierOrderItem, quantity: number) {
    invalidateAttempt();
    setDrafts((current) => ({
      ...current,
      [item.id]: {
        included: true,
        quantity,
      },
    }));
  }

  function handleConfirm() {
    if (!canSubmit) {
      setError(
        selectedLineCount === 0
          ? "Selecione ao menos um item para registrar a entrada."
          : "Revise as quantidades informadas antes de continuar.",
      );
      return;
    }

    const idempotencyKey =
      idempotencyKeyRef.current ?? crypto.randomUUID();
    idempotencyKeyRef.current = idempotencyKey;
    setError(null);

    runMutation(async (isCurrentVisit) => {
      const result = await createSupplierOrderStockEntryAction({
        supplierOrderId: order.id,
        lines: selectedItems.map((item) => ({
          supplierOrderItemId: item.id,
          quantity: drafts[item.id].quantity,
        })),
        note: note.trim() || null,
        expectedUpdatedAt: order.updatedAt,
        idempotencyKey,
      });

      if (!isCurrentVisit()) return;
      if (!result.ok) {
        if (result.stale) {
          idempotencyKeyRef.current = null;
          onStale(result.error);
          return;
        }

        setError(result.error);
        return;
      }

      idempotencyKeyRef.current = null;
      const quantityLabel = formatCount(
        result.receipt.stockEntryQuantity,
        "unidade foi lançada",
        "unidades foram lançadas",
      );
      onSuccess(
        result.receipt,
        `Entrada registrada no estoque com sucesso. ${quantityLabel} no estoque.`,
      );
    });
  }

  return (
    <DialogShell
      title="Dar entrada no estoque"
      titleId={titleId}
      descriptionId={descriptionId}
      dialogRef={dialogRef}
      isPending={isPending}
      onClose={onClose}
      wide
      compactMobileHeader
    >
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
        <div className="border-b border-border-neutral px-3 py-3 sm:px-5 sm:py-4">
          <p
            id={descriptionId}
            className="text-sm leading-5 font-semibold text-text-muted"
          >
            Selecione as quantidades retiradas que serão lançadas no estoque.
          </p>
          <p className="mt-1 font-mono text-sm font-black text-text-primary">
            Pedido {order.negotiationNumber}
          </p>
        </div>

        <div className="space-y-2.5 px-3 py-3 sm:px-5 sm:py-4">
          {eligibleItems.map((item, index) => {
            const draft = drafts[item.id];
            const code =
              item.commercialCodeSnapshot ?? item.codeSnapshot;
            const hasImage =
              Boolean(item.imageUrl) ||
              item.compatibleKitImages.length > 0;

            return (
              <article
                key={item.id}
                className={`rounded-xl border bg-white p-3 transition sm:p-4 ${
                  draft.included
                    ? "border-emerald-300"
                    : "border-border-neutral opacity-70"
                }`}
              >
                <div className="min-w-0">
                  <div className="flex min-w-0 flex-wrap items-center gap-2">
                    <span className="rounded-full bg-app-background px-2 py-1 text-[0.62rem] font-black text-text-muted uppercase">
                      {compactItemTypeLabel(item.itemTypeSnapshot)}
                    </span>
                    <strong className="font-mono text-sm font-black text-text-primary sm:text-base">
                      {code}
                    </strong>
                    {hasImage ? (
                      <OrderItemImageButton
                        code={code}
                        imageUrl={item.imageUrl}
                        compatibleKitImages={item.compatibleKitImages}
                      />
                    ) : null}
                  </div>
                  <p className="mt-1 break-words text-sm leading-5 font-semibold text-text-primary">
                    {item.descriptionSnapshot}
                    {item.modelSnapshot &&
                    !normalizeSearch(item.descriptionSnapshot).includes(
                      normalizeSearch(item.modelSnapshot),
                    )
                      ? ` · ${item.modelSnapshot}`
                      : ""}
                  </p>
                  <p className="mt-1.5 text-xs leading-5 font-semibold text-text-muted sm:text-sm">
                    Retirado:{" "}
                    <strong className="font-mono text-text-primary">
                      {quantityFormatter.format(item.pickedQuantity)}
                    </strong>
                    {" · "}Já lançado:{" "}
                    <strong className="font-mono text-text-primary">
                      {quantityFormatter.format(item.stockedQuantity)}
                    </strong>
                    {" · "}Disponível para entrada:{" "}
                    <strong className="font-mono text-emerald-800">
                      {quantityFormatter.format(item.waitingStockQuantity)}
                    </strong>
                  </p>
                </div>

                <div className="mt-2 flex flex-col gap-2 border-t border-border-neutral pt-2 sm:flex-row sm:items-end sm:justify-between">
                  <label className="inline-flex min-h-10 items-center gap-2 text-xs font-black text-text-primary">
                    <input
                      ref={index === 0 ? firstControlRef : undefined}
                      type="checkbox"
                      checked={draft.included}
                      disabled={isPending}
                      aria-describedby={error ? errorId : undefined}
                      onChange={(event) =>
                        toggleLine(item, event.target.checked)
                      }
                      className="nk-focus size-5 accent-emerald-700"
                    />
                    Incluir nesta entrada
                  </label>
                  <div>
                    <span className="mb-1 block text-xs font-black text-text-primary">
                      Quantidade para entrada
                    </span>
                    <QuantityControl
                      label={`Quantidade para entrada de ${code}`}
                      minimum={1}
                      maximum={item.waitingStockQuantity}
                      value={draft.quantity}
                      disabled={isPending || !draft.included}
                      onChange={(quantity) =>
                        updateQuantity(item, quantity)
                      }
                    />
                  </div>
                </div>
              </article>
            );
          })}
        </div>

        <div className="border-t border-border-neutral px-3 py-3 sm:px-5 sm:py-4">
          <label className="block">
            <span className="mb-1.5 flex items-center justify-between gap-3 text-xs font-black text-text-primary">
              <span>Observação (opcional)</span>
              <span className="font-mono text-text-muted">
                {note.length}/500
              </span>
            </span>
            <textarea
              rows={3}
              maxLength={500}
              value={note}
              disabled={isPending}
              onChange={(event) => {
                invalidateAttempt();
                setNote(event.target.value);
              }}
              placeholder="Ex.: mercadoria conferida no recebimento"
              className="nk-focus w-full resize-y rounded-xl border border-border-neutral p-3 text-sm font-semibold text-text-primary disabled:bg-slate-100"
            />
          </label>

          <dl className="mt-3 grid grid-cols-2 gap-2 rounded-xl border border-border-neutral bg-app-background p-3">
            <div>
              <dt className="text-[0.65rem] font-black text-text-muted uppercase">
                Itens selecionados
              </dt>
              <dd className="mt-0.5 font-mono text-lg font-black text-text-primary">
                {formatCount(selectedLineCount, "item", "itens")}
              </dd>
            </div>
            <div>
              <dt className="text-[0.65rem] font-black text-text-muted uppercase">
                Total de unidades
              </dt>
              <dd className="mt-0.5 font-mono text-lg font-black text-text-primary">
                {formatCount(selectedQuantity, "unidade", "unidades")}
              </dd>
            </div>
          </dl>

          <div className="mt-3 rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-3 text-xs leading-5 font-semibold text-emerald-950 sm:text-sm">
            <strong>Esta operação criará uma entrada real no estoque.</strong>
            <p>
              Os saldos serão atualizados e a operação ficará registrada no
              Histórico de movimentações. O pedido não será reaberto e seu
              status não será alterado.
            </p>
            {order.closureKind === "FINALIZED" ? (
              <p className="mt-1">
                Este pedido continuará finalizado após a entrada.
              </p>
            ) : null}
            {order.closureKind === "CANCELLED" ? (
              <p className="mt-1">
                Somente as quantidades já retiradas serão lançadas. O pedido
                continuará cancelado.
              </p>
            ) : null}
          </div>

          {error ? (
            <p
              id={errorId}
              role="alert"
              className="mt-3 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm font-semibold text-red-900"
            >
              {error}
            </p>
          ) : null}
        </div>
      </div>

      <div className="flex shrink-0 flex-col-reverse gap-2 border-t border-border-neutral bg-white p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:flex-row sm:justify-end sm:p-4">
        <button
          type="button"
          disabled={isPending}
          onClick={onClose}
          className="nk-focus min-h-12 rounded-xl border border-border-neutral px-5 text-sm font-black text-text-primary transition hover:bg-app-background disabled:opacity-50"
        >
          Voltar
        </button>
        <button
          type="button"
          disabled={!canSubmit}
          onClick={handleConfirm}
          className="nk-focus min-h-12 rounded-xl bg-emerald-700 px-5 text-sm font-black text-white transition hover:bg-emerald-800 disabled:cursor-not-allowed disabled:bg-slate-300 disabled:text-slate-600"
        >
          {isPending
            ? "Registrando entrada..."
            : "Confirmar entrada no estoque"}
        </button>
      </div>
    </DialogShell>
  );
}

function OrderDetailsDialog({
  items,
  onClose,
  onEdit,
  onFinalized,
  onMutated,
  onStale,
  order,
  readOnly = false,
}: {
  items: SupplierOrderItem[];
  onClose: () => void;
  onEdit: () => void;
  onFinalized: (message?: string) => void;
  onMutated: (message: string) => void;
  onStale: (message: string) => void;
  order: SupplierOrderSummary;
  readOnly?: boolean;
}) {
  const titleId = useId();
  const descriptionId = useId();
  const headerActionsMenuId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const headerActionsRef = useRef<HTMLDivElement>(null);
  const headerActionsButtonRef = useRef<HTMLButtonElement>(null);
  const firstHeaderActionRef = useRef<HTMLButtonElement>(null);
  const [confirmation, setConfirmation] =
    useState<ConfirmationKind | null>(null);
  const [finalizing, setFinalizing] = useState(false);
  const [stockEntryOpen, setStockEntryOpen] = useState(false);
  const [headerActionsOpen, setHeaderActionsOpen] = useState(false);
  const [isPending] = useTransition();
  useRouteTransientCleanup(() => {
    setConfirmation(null);
    setFinalizing(false);
    setStockEntryOpen(false);
    setHeaderActionsOpen(false);
  });

  const closeHeaderActions = useCallback((restoreFocus = true) => {
    setHeaderActionsOpen(false);

    if (restoreFocus) {
      window.requestAnimationFrame(() =>
        headerActionsButtonRef.current?.focus(),
      );
    }
  }, []);
  useSemanticTransient(headerActionsOpen, () => closeHeaderActions());

  const handleClose = useCallback(() => {
    if (!isPending) {
      onClose();
    }
  }, [isPending, onClose]);

  useAccessibleDialog(
    dialogRef,
    closeButtonRef,
    isPending || Boolean(confirmation) || finalizing || stockEntryOpen,
    handleClose,
  );

  useEffect(() => {
    if (!headerActionsOpen) {
      return;
    }

    const focusFrame = window.requestAnimationFrame(() =>
      firstHeaderActionRef.current?.focus(),
    );

    function handlePointerDown(event: PointerEvent) {
      if (
        event.target instanceof Node &&
        !headerActionsRef.current?.contains(event.target)
      ) {
        closeHeaderActions();
      }
    }

    function handleMenuKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        closeHeaderActions();
        return;
      }

      if (
        !["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key) ||
        !headerActionsRef.current
      ) {
        return;
      }

      const actions = Array.from(
        headerActionsRef.current.querySelectorAll<HTMLButtonElement>(
          '[role="menuitem"]:not([disabled])',
        ),
      );

      if (actions.length === 0) {
        return;
      }

      event.preventDefault();
      const currentIndex = actions.indexOf(
        document.activeElement as HTMLButtonElement,
      );
      const nextIndex =
        event.key === "Home"
          ? 0
          : event.key === "End"
            ? actions.length - 1
            : event.key === "ArrowUp"
              ? (currentIndex - 1 + actions.length) % actions.length
              : (currentIndex + 1) % actions.length;
      actions[nextIndex]?.focus();
    }

    document.addEventListener("pointerdown", handlePointerDown);
    document.addEventListener("keydown", handleMenuKeyDown, true);

    return () => {
      window.cancelAnimationFrame(focusFrame);
      document.removeEventListener("pointerdown", handlePointerDown);
      document.removeEventListener("keydown", handleMenuKeyDown, true);
    };
  }, [closeHeaderActions, headerActionsOpen]);

  if (confirmation) {
    return (
      <ConfirmationDialog
        kind={confirmation}
        order={order}
        onClose={() => setConfirmation(null)}
        onStale={onStale}
        onSuccess={(message, receipt) => {
          setConfirmation(null);
          if (receipt.closureKind === "FINALIZED") onFinalized(`${message} Pedido finalizado automaticamente e movido para o Histórico.`);
          else onMutated(message);
        }}
      />
    );
  }

  if (finalizing) {
    return (
      <FinalizationDialog
        order={order}
        onClose={() => setFinalizing(false)}
        onStale={(message) => {
          setFinalizing(false);
          onStale(message);
        }}
        onSuccess={onFinalized}
      />
    );
  }

  if (stockEntryOpen) {
    return (
      <StockEntryDialog
        order={order}
        items={items}
        onClose={() => setStockEntryOpen(false)}
        onStale={(message) => {
          setStockEntryOpen(false);
          onStale(message);
        }}
        onSuccess={(_receipt, message) => {
          setStockEntryOpen(false);
          onMutated(message);
        }}
      />
    );
  }

  const canEdit =
    !readOnly &&
    (order.status === "PENDING" || order.status === "PARTIAL");
  const canMarkAll =
    !readOnly &&
    order.status !== "CANCELLED" &&
    order.status !== "COMPLETED" &&
    order.readyWaitingPickupQuantity > 0;
  const canCancelFull =
    canEdit &&
    order.pickedQuantity === 0 &&
    order.stockedQuantity === 0 &&
    order.waitingPickupQuantity > 0;
  const canCancelRemaining =
    canEdit &&
    (order.pickedQuantity > 0 || order.stockedQuantity > 0) &&
    order.waitingPickupQuantity > 0;
  const canFinalize =
    !readOnly &&
    order.status === "COMPLETED" &&
    order.closureKind === null &&
    order.cancelledAt === null;
  const globalActionVisibility = getSupplierOrderGlobalActionVisibility({
    canMarkAll,
    readyWaitingPickupQuantity: order.readyWaitingPickupQuantity,
    waitingStockQuantity: readOnly ? 0 : order.waitingStockQuantity,
  });
  const hasHeaderActions =
    canEdit || canCancelFull || canCancelRemaining || canFinalize;
  const waitingStockMessage =
    order.waitingStockQuantity === 1
      ? "1 unidade aguarda entrada no estoque"
      : `${quantityFormatter.format(
          order.waitingStockQuantity,
        )} unidades aguardam entrada no estoque`;
  const headerActions = hasHeaderActions ? (
    <>
      <div className="hidden items-center gap-2 lg:flex">
        {canEdit ? (
          <button
            type="button"
            disabled={isPending}
            onClick={onEdit}
            className="nk-focus min-h-9 rounded-lg border border-white/25 px-3 text-xs font-black text-white transition hover:border-white/50 hover:bg-white/10 disabled:cursor-not-allowed disabled:opacity-50"
          >
            Editar pedido
          </button>
        ) : null}
        {canCancelFull ? (
          <button
            type="button"
            disabled={isPending}
            onClick={() => setConfirmation("CANCEL")}
            className="nk-focus min-h-9 rounded-lg border border-red-300/80 px-3 text-xs font-black text-red-200 transition hover:bg-red-500/10 disabled:cursor-not-allowed disabled:opacity-50"
          >
            Excluir pedido
          </button>
        ) : null}
        {canCancelRemaining ? (
          <button
            type="button"
            disabled={isPending}
            onClick={() => setConfirmation("CANCEL_REMAINING")}
            className="nk-focus min-h-9 rounded-lg border border-red-300/80 px-3 text-xs font-black text-red-200 transition hover:bg-red-500/10 disabled:cursor-not-allowed disabled:opacity-50"
          >
            Excluir saldo restante
          </button>
        ) : null}
        {canFinalize ? (
          <button
            type="button"
            disabled={isPending}
            onClick={() => setFinalizing(true)}
            className="nk-focus min-h-9 rounded-lg border border-emerald-300/80 px-3 text-xs font-black text-emerald-200 transition hover:bg-emerald-500/10 disabled:cursor-not-allowed disabled:opacity-50"
          >
            Finalizar pedido
          </button>
        ) : null}
      </div>

      <div ref={headerActionsRef} className="relative lg:hidden">
        <button
          ref={headerActionsButtonRef}
          type="button"
          aria-label="Ações do pedido"
          aria-haspopup="menu"
          aria-expanded={headerActionsOpen}
          aria-controls={headerActionsMenuId}
          disabled={isPending}
          onClick={() => setHeaderActionsOpen((current) => !current)}
          className="nk-focus inline-flex size-12 items-center justify-center rounded-xl border border-white/20 text-2xl leading-none font-black text-white transition hover:border-brand-gold hover:bg-white/10 disabled:cursor-not-allowed disabled:opacity-50"
        >
          ⋮
        </button>

        {headerActionsOpen ? (
          <div
            id={headerActionsMenuId}
            role="menu"
            aria-label="Ações do pedido"
            className="absolute top-[calc(100%+0.5rem)] right-0 z-50 w-60 overflow-hidden rounded-xl border border-border-neutral bg-white p-1.5 text-text-primary shadow-2xl"
          >
            {canEdit ? (
              <button
                ref={firstHeaderActionRef}
                type="button"
                role="menuitem"
                disabled={isPending}
                onClick={() => {
                  closeHeaderActions(false);
                  onEdit();
                }}
                className="nk-focus flex min-h-12 w-full items-center rounded-lg px-3 text-left text-base font-black transition hover:bg-app-background disabled:opacity-50"
              >
                Editar pedido
              </button>
            ) : null}
            {canCancelFull ? (
              <button
                ref={canEdit ? undefined : firstHeaderActionRef}
                type="button"
                role="menuitem"
                disabled={isPending}
                onClick={() => {
                  closeHeaderActions(false);
                  setConfirmation("CANCEL");
                }}
                className="nk-focus flex min-h-12 w-full items-center rounded-lg px-3 text-left text-base font-black text-red-700 transition hover:bg-red-50 disabled:opacity-50"
              >
                Excluir pedido
              </button>
            ) : null}
            {canCancelRemaining ? (
              <button
                ref={
                  !canEdit && !canCancelFull
                    ? firstHeaderActionRef
                    : undefined
                }
                type="button"
                role="menuitem"
                disabled={isPending}
                onClick={() => {
                  closeHeaderActions(false);
                  setConfirmation("CANCEL_REMAINING");
                }}
                className="nk-focus flex min-h-12 w-full items-center rounded-lg px-3 text-left text-base font-black text-red-700 transition hover:bg-red-50 disabled:opacity-50"
              >
                Excluir saldo restante
              </button>
            ) : null}
            {canFinalize ? (
              <button
                ref={
                  !canEdit && !canCancelFull && !canCancelRemaining
                    ? firstHeaderActionRef
                    : undefined
                }
                type="button"
                role="menuitem"
                disabled={isPending}
                onClick={() => {
                  closeHeaderActions(false);
                  setFinalizing(true);
                }}
                className="nk-focus flex min-h-12 w-full items-center rounded-lg px-3 text-left text-base font-black text-emerald-800 transition hover:bg-emerald-50 disabled:opacity-50"
              >
                Finalizar pedido
              </button>
            ) : null}
          </div>
        ) : null}
      </div>
    </>
  ) : null;

  return (
    <DialogShell
      title={`Pedido ${order.negotiationNumber}`}
      semanticTransient={false}
      titleId={titleId}
      descriptionId={descriptionId}
      dialogRef={dialogRef}
      closeButtonRef={closeButtonRef}
      headerActions={headerActions}
      isPending={isPending}
      onClose={handleClose}
      wide
      compactMobileHeader
    >
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
        <div className="border-b border-border-neutral px-3 py-2.5 sm:px-4 sm:py-3">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <p
              id={descriptionId}
              className="text-base font-black text-brand-gold-ink sm:text-sm"
            >
              {formatOrderDate(order.orderDate)}
            </p>
            {readOnly ? (
              <ClosureBadge closureKind={order.closureKind} />
            ) : (
              <StatusBadge status={order.status} />
            )}
          </div>
          {order.notes ? (
            <p className="mt-2 rounded-lg bg-app-background px-3 py-1.5 text-xs leading-5 font-semibold text-text-primary sm:text-sm">
              {order.notes}
            </p>
          ) : null}
        </div>

        <section
          className={`border-b border-border-neutral px-3 py-3 sm:px-4 ${
            order.status === "COMPLETED" ? "bg-emerald-50/35" : "bg-white"
          }`}
          aria-labelledby={`${titleId}-progress`}
        >
          <div className="flex items-end justify-between gap-4">
            <div>
              <h3
                id={`${titleId}-progress`}
                className="text-[0.68rem] font-black tracking-[0.14em] text-text-muted uppercase"
              >
                Progresso da retirada
              </h3>
              <p className="mt-0.5 text-lg font-black text-text-primary sm:text-base">
                <span className="font-mono">
                  {quantityFormatter.format(order.pickedQuantity)}
                </span>{" "}
                de{" "}
                <span className="font-mono">
                  {quantityFormatter.format(order.orderedQuantity)}
                </span>{" "}
                unidades
              </p>
            </div>
            <strong className="font-mono text-lg font-black text-emerald-800 sm:text-xl">
              {Math.round(order.pickupPercentage)}%
            </strong>
          </div>
          <div
            className="mt-2 h-2 overflow-hidden rounded-full bg-slate-200"
            role="progressbar"
            aria-valuemin={0}
            aria-valuemax={order.orderedQuantity}
            aria-valuenow={order.pickedQuantity}
            aria-label={`Progresso do pedido ${order.negotiationNumber}`}
          >
            <span
              className="block h-full rounded-full bg-emerald-600"
              style={{
                width: `${Math.max(
                  0,
                  Math.min(100, order.pickupPercentage),
                )}%`,
              }}
            />
          </div>
          {order.waitingPickupQuantity > 0 ? (
            <p className="mt-1.5 text-base font-bold text-amber-900 sm:text-xs">
              Faltam {quantityFormatter.format(order.waitingPickupQuantity)} unidade(s).
            </p>
          ) : null}
          {order.cancelledQuantity > 0 ? (
            <p className="mt-1 text-base font-bold text-red-800 sm:text-xs">
              {quantityFormatter.format(order.cancelledQuantity)} unidades
              canceladas.
            </p>
          ) : null}
          {order.readyWaitingPickupQuantity > 0 ? (
            <p className="mt-1 inline-flex items-center gap-1 text-base font-bold text-emerald-800 sm:text-xs">
              <span aria-hidden="true" className="size-1.5 rounded-full bg-emerald-600" />
              Pronto aguardando retirada: {" "}
              {quantityFormatter.format(order.readyWaitingPickupQuantity)}
            </p>
          ) : null}
        </section>

        {readOnly ? (
          <section className="border-b border-border-neutral px-3 py-2.5 sm:px-4 sm:py-3">
            <h3 className="text-sm font-black text-text-primary">
              Encerramento
            </h3>
            <dl className="mt-2 grid gap-2 text-xs sm:grid-cols-2 sm:text-sm">
              <div className="rounded-lg bg-app-background px-3 py-2">
                <dt className="font-bold text-text-muted">
                  Data e hora
                </dt>
                <dd className="mt-0.5 font-black text-text-primary">
                  {formatDateTime(order.closedAt)}
                </dd>
              </div>
              <div className="rounded-lg bg-app-background px-3 py-2">
                <dt className="font-bold text-text-muted">
                  Encerrado por
                </dt>
                <dd className="mt-0.5 font-black text-text-primary">
                  {order.closedByName ?? "Não informado"}
                </dd>
              </div>
            </dl>
            {(order.closureKind === "FINALIZED"
              ? order.finalizationNote
              : order.cancellationNote) ? (
              <p className="mt-2 rounded-lg border border-border-neutral bg-white px-3 py-2 text-xs leading-5 font-semibold text-text-primary sm:text-sm">
                <strong>
                  {order.closureKind === "FINALIZED"
                    ? "Observação final:"
                    : "Motivo do cancelamento:"}
                </strong>{" "}
                {order.closureKind === "FINALIZED"
                  ? order.finalizationNote
                  : order.cancellationNote}
              </p>
            ) : null}
          </section>
        ) : null}

        <section
          className="px-3 py-3 sm:px-4"
          aria-labelledby={`${titleId}-items`}
        >
          <div className="flex items-end justify-between gap-3">
            <div>
              <p className="hidden text-[0.64rem] font-black tracking-[0.15em] text-brand-gold-ink uppercase sm:block">
                Ordem de produção
              </p>
              <h3
                id={`${titleId}-items`}
                className="text-lg font-black text-text-primary"
              >
                Descrição dos Produtos
              </h3>
            </div>
            <span className="font-mono text-base font-black text-text-muted sm:text-xs">
              {items.length} {items.length === 1 ? "item" : "itens"}
            </span>
          </div>

          <div
            role="table"
            aria-label={`Itens do Pedido ${order.negotiationNumber}`}
            className="mt-2 overflow-hidden rounded-xl border border-border-neutral bg-white"
          >
            <div
              role="row"
              className="hidden gap-x-2 border-b border-brand-charcoal/15 bg-brand-charcoal px-2.5 py-2 text-[0.6rem] font-black tracking-[0.08em] text-white uppercase sm:grid sm:grid-cols-[minmax(5rem,0.72fr)_minmax(0,3fr)_minmax(4rem,0.55fr)_minmax(4.75rem,0.68fr)] sm:px-3 sm:text-[0.66rem]"
            >
              <span role="columnheader">Cód.</span>
              <span role="columnheader">Descrição dos Produtos</span>
              <span role="columnheader" className="text-right">Qtde.</span>
              <span role="columnheader" className="text-right">Retirado</span>
            </div>
            {items.map((item) => {
              const code =
                item.commercialCodeSnapshot ?? item.codeSnapshot;
              const fullyPicked =
                item.orderedQuantity > 0 &&
                item.pickedQuantity === item.orderedQuantity;
              const partiallyPicked =
                item.pickedQuantity > 0 && !fullyPicked;

              return (
                <div
                  key={item.id}
                  role="row"
                  data-pickup-state={
                    fullyPicked ? "complete" : partiallyPicked ? "partial" : "pending"
                  }
                  className={`grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 border-b border-border-neutral px-3 py-3 last:border-b-0 sm:gap-x-2 sm:grid-cols-[minmax(5rem,0.72fr)_minmax(0,3fr)_minmax(4rem,0.55fr)_minmax(4.75rem,0.68fr)] sm:py-2.5 ${
                    fullyPicked ? "bg-emerald-50/55" : "bg-white"
                  }`}
                >
                  <div role="cell" className="col-start-1 row-start-1 min-w-0 self-start text-lg font-black text-brand-gold-ink sm:col-start-auto sm:row-start-auto sm:text-sm">
                    <OrderItemImageCode
                      code={code}
                      imageUrl={item.imageUrl}
                      compatibleKitImages={item.compatibleKitImages}
                    />
                  </div>
                  <div role="cell" className="col-start-1 row-start-2 min-w-0 sm:col-start-auto sm:row-start-auto">
                    <p className="break-words text-base leading-6 font-bold text-text-primary sm:text-sm sm:leading-5">
                      {item.descriptionSnapshot}
                      {item.modelSnapshot &&
                      !normalizeSearch(item.descriptionSnapshot).includes(
                        normalizeSearch(item.modelSnapshot),
                      )
                        ? ` · ${item.modelSnapshot}`
                        : ""}
                    </p>
                    {item.notes ? (
                      <p className="mt-0.5 break-words text-base leading-6 font-semibold text-text-muted sm:text-xs sm:leading-4">
                        Obs.: {item.notes}
                      </p>
                    ) : null}
                  </div>
                  <div role="cell" className="col-start-2 row-start-1 flex items-baseline justify-end gap-1.5 text-right font-mono text-lg font-black text-text-primary sm:col-start-auto sm:row-start-auto sm:block sm:text-sm">
                    {quantityFormatter.format(item.orderedQuantity)}
                    {/* Same-width labels keep both numbers in one column on phones. */}
                    <span className="w-[4.75rem] text-left font-sans text-sm font-bold text-text-muted sm:hidden">
                      {item.orderedQuantity === 1 ? "pedido" : "pedidos"}
                    </span>
                  </div>
                  <div
                    role="cell"
                    className={`col-start-2 row-start-2 flex items-baseline justify-end gap-1.5 self-start text-right font-mono text-lg font-black sm:col-start-auto sm:row-start-auto sm:items-center sm:gap-1 sm:self-auto sm:text-sm ${
                      fullyPicked
                        ? "text-emerald-800"
                        : partiallyPicked
                          ? "text-brand-gold-ink"
                          : "text-text-muted/65"
                    }`}
                  >
                    {fullyPicked ? <CheckIcon aria-hidden="true" className="size-4 shrink-0 self-center sm:size-3.5" /> : null}
                    {quantityFormatter.format(item.pickedQuantity)}
                    <span className="w-[4.75rem] text-left font-sans text-sm font-bold sm:hidden">
                      {item.pickedQuantity === 1 ? "retirado" : "retirados"}
                    </span>
                  </div>
                  {item.readyWaitingPickupQuantity > 0 ? (
                    <p className="col-start-1 col-end-3 mt-1 inline-flex items-center gap-1 text-base leading-6 font-bold text-emerald-800 sm:col-start-2 sm:col-end-5 sm:text-xs sm:leading-4">
                      <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-emerald-600" />
                      Pronto para retirar: {quantityFormatter.format(item.readyWaitingPickupQuantity)}
                    </p>
                  ) : null}
                  {item.cancelledQuantity > 0 ? (
                    <p className="col-start-1 col-end-3 mt-1 text-base font-bold text-red-800 sm:col-start-2 sm:col-end-5 sm:text-xs">
                      Cancelado: {quantityFormatter.format(item.cancelledQuantity)}
                    </p>
                  ) : null}
                  {item.waitingStockQuantity > 0 ? (
                    <p className="col-start-1 col-end-3 mt-1 text-base font-bold text-amber-900 sm:col-start-2 sm:col-end-5 sm:text-xs">
                      Pendente antigo de entrada: {quantityFormatter.format(item.waitingStockQuantity)}
                    </p>
                  ) : null}
                </div>
              );
            })}
          </div>
        </section>

        {readOnly ? (
          <section className="border-t border-border-neutral px-3 py-2 sm:px-4">
            <p
              className={`rounded-lg border px-3 py-2 text-xs font-bold ${
                order.waitingStockQuantity > 0
                  ? "border-amber-200 bg-amber-50 text-amber-950"
                  : "border-emerald-200 bg-emerald-50 text-emerald-950"
              }`}
            >
              {order.waitingStockQuantity > 0
                ? order.waitingStockQuantity === 1
                  ? "1 unidade aguardando entrada no estoque."
                  : `${quantityFormatter.format(order.waitingStockQuantity)} unidades aguardando entrada no estoque.`
                : order.pickedQuantity > 0
                  ? "Entrada no estoque concluída."
                  : "Sem entrada aplicável."}
            </p>
          </section>
        ) : order.waitingStockQuantity > 0 ? (
          <section className="border-t border-border-neutral px-3 py-2 sm:px-4">
            <p className="rounded-lg border border-brand-gold/35 bg-brand-gold-soft/40 px-3 py-1.5 text-xs font-bold text-text-primary">
              {waitingStockMessage}.
            </p>
          </section>
        ) : order.pickedQuantity > 0 ? (
          <section className="border-t border-border-neutral px-3 py-2 sm:px-4">
            <p className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-1.5 text-xs font-bold text-emerald-950">
              Todas as unidades retiradas já foram lançadas no estoque.
            </p>
          </section>
        ) : null}

        {globalActionVisibility.showDock ? (
          <div
            data-testid="supplier-order-action-dock"
            className="pointer-events-none sticky bottom-2 z-10 flex justify-end px-2 pb-[max(0.125rem,env(safe-area-inset-bottom))] sm:px-4"
          >
            <div className="pointer-events-auto flex w-fit max-w-[min(100%,17rem)] flex-col items-stretch gap-1 rounded-xl border border-brand-charcoal/15 bg-surface/95 p-1 shadow-[0_10px_24px_-18px_rgba(23,29,33,0.6)] backdrop-blur-sm sm:inline-flex sm:w-auto sm:max-w-full sm:flex-row sm:items-center sm:gap-1.5 sm:rounded-2xl sm:p-1.5 sm:shadow-[0_14px_32px_-18px_rgba(23,29,33,0.65)]">
              {globalActionVisibility.showMarkAll ? (
                <button
                  type="button"
                  disabled={isPending}
                  onClick={() => setConfirmation("MARK_ALL")}
                  className="nk-focus inline-flex min-h-12 min-w-0 items-center justify-center gap-2 rounded-xl border border-brand-charcoal bg-brand-charcoal px-3 text-center text-sm leading-tight font-black text-white transition hover:bg-brand-charcoal-soft disabled:cursor-not-allowed disabled:border-slate-300 disabled:bg-slate-300 disabled:text-slate-600 sm:min-h-10 sm:px-4 sm:text-sm"
                >
                  <PickupReadyIcon className="size-4 shrink-0 text-emerald-300" />
                  Retirar prontos
                </button>
              ) : null}
              {globalActionVisibility.showStockEntry ? (
                <button
                  type="button"
                  disabled={isPending}
                  onClick={() => {
                    setStockEntryOpen(true);
                  }}
                  className="nk-focus min-h-12 min-w-0 rounded-xl border border-brand-charcoal/25 bg-white px-3 text-center text-sm leading-tight font-black text-text-primary transition hover:border-brand-gold-dark hover:bg-brand-gold-soft/35 disabled:cursor-not-allowed disabled:border-slate-200 disabled:bg-slate-100 disabled:text-slate-500 sm:min-h-10 sm:px-4 sm:text-sm"
                >
                  Dar entrada no estoque
                </button>
              ) : null}
            </div>
          </div>
        ) : null}
      </div>
    </DialogShell>
  );
}

function orderMatchesPeriod(orderDate: string, period: PeriodFilter) {
  if (period === "ALL") {
    return true;
  }

  const [year, month, day] = orderDate.split("-").map(Number);
  const date = new Date(year, month - 1, day);
  const today = new Date();
  today.setHours(23, 59, 59, 999);

  if (period === "MONTH") {
    return (
      date.getFullYear() === today.getFullYear() &&
      date.getMonth() === today.getMonth()
    );
  }

  const days = Number(period);
  const start = new Date(today);
  start.setDate(start.getDate() - days + 1);
  start.setHours(0, 0, 0, 0);
  return date >= start && date <= today;
}

function historyOrderMatchesPeriod(
  closedAt: string | null,
  period: PeriodFilter,
) {
  if (period === "ALL") {
    return true;
  }

  if (!closedAt) {
    return false;
  }

  const date = new Date(closedAt);
  const today = new Date();
  today.setHours(23, 59, 59, 999);

  if (period === "MONTH") {
    return (
      date.getFullYear() === today.getFullYear() &&
      date.getMonth() === today.getMonth()
    );
  }

  const days = Number(period);
  const start = new Date(today);
  start.setDate(start.getDate() - days + 1);
  start.setHours(0, 0, 0, 0);
  return date >= start && date <= today;
}

type AsyncDataState<T> =
  | { status: "idle" | "loading"; data: null; error: null }
  | { status: "ready"; data: T; error: null }
  | { status: "error"; data: null; error: string };

function useSupplierOrderDetail(
  orderId: string | null,
  view: SupplierOrderView,
  reloadKey: number,
) {
  const [state, setState] = useState<AsyncDataState<SupplierOrderDetailData>>({
    status: "idle",
    data: null,
    error: null,
  });
  const sequenceRef = useRef(0);

  useEffect(() => {
    if (!orderId) {
      sequenceRef.current += 1;
      return;
    }

    const controller = new AbortController();
    const requestSequence = ++sequenceRef.current;
    const timeoutId = window.setTimeout(() => {
      setState({ status: "loading", data: null, error: null });
      void fetch(`/api/supplier-orders/${encodeURIComponent(orderId)}?view=${view}`, {
        cache: "no-store",
        signal: controller.signal,
      })
      .then(async (response) => {
        const payload = (await response.json()) as
          | SupplierOrderDetailData
          | { error?: string };
        if (!response.ok || !("order" in payload)) {
          throw new Error(
            "error" in payload && payload.error
              ? payload.error
              : "Não foi possível carregar este pedido agora.",
          );
        }
        if (
          isLatestSupplierOrderRequest(
            requestSequence,
            sequenceRef.current,
            orderId,
            orderId,
          )
        ) {
          setState({ status: "ready", data: payload, error: null });
          void fetch(
            `/api/supplier-orders/${encodeURIComponent(orderId)}/media?view=${view}`,
            { cache: "no-store", signal: controller.signal },
          )
            .then(async (mediaResponse) => {
              const mediaPayload = (await mediaResponse.json()) as
                | SupplierOrderMediaData
                | { error?: string };
              if (!mediaResponse.ok || !("items" in mediaPayload)) return;
              if (
                !isLatestSupplierOrderRequest(
                  requestSequence,
                  sequenceRef.current,
                  orderId,
                  orderId,
                )
              ) {
                return;
              }
              setState((current) =>
                current.status === "ready" &&
                current.data.order.id === orderId
                  ? {
                      status: "ready",
                      data: {
                        ...current.data,
                        items: mergeSupplierOrderMedia(
                          current.data.items,
                          mediaPayload.items,
                        ),
                      },
                      error: null,
                    }
                  : current,
              );
            })
            .catch(() => {
              // Media is optional; the snapshot-based operational detail stays usable.
            });
        }
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        if (
          isLatestSupplierOrderRequest(
            requestSequence,
            sequenceRef.current,
            orderId,
            orderId,
          )
        ) {
          setState({
            status: "error",
            data: null,
            error:
              error instanceof Error
                ? error.message
                : "Não foi possível carregar este pedido agora.",
          });
        }
      });
    }, 0);

    return () => {
      window.clearTimeout(timeoutId);
      controller.abort();
    };
  }, [orderId, reloadKey, view]);

  if (!orderId) {
    return { status: "idle", data: null, error: null } as const;
  }

  if (state.status === "ready" && state.data.order.id !== orderId) {
    return { status: "loading", data: null, error: null } as const;
  }

  return state;
}

function useSupplierOrderSearch(
  query: string,
  view: SupplierOrderView,
) {
  const [searchState, setSearchState] = useState<{
    query: string;
    matchingOrderIds: Set<string>;
    loading: boolean;
  }>({ query: "", matchingOrderIds: new Set(), loading: false });

  useEffect(() => {
    const trimmed = query.trim();
    if (trimmed.length < 2) {
      return;
    }
    const controller = new AbortController();
    const timeoutId = window.setTimeout(() => {
      setSearchState({
        query: trimmed,
        matchingOrderIds: new Set(),
        loading: true,
      });
      void fetch(
        `/api/supplier-orders/search?view=${view}&q=${encodeURIComponent(trimmed)}`,
        { cache: "no-store", signal: controller.signal },
      )
        .then(async (response) => {
          const payload = (await response.json()) as
            | SupplierOrderSearchData
            | { error?: string };
          if (!response.ok || !("orderIds" in payload)) {
            throw new Error("Pesquisa indisponível");
          }
          setSearchState({
            query: trimmed,
            matchingOrderIds: new Set(payload.orderIds),
            loading: false,
          });
        })
        .catch(() => {
          if (!controller.signal.aborted) {
            setSearchState({
              query: trimmed,
              matchingOrderIds: new Set(),
              loading: false,
            });
          }
        });
    }, 250);

    return () => {
      window.clearTimeout(timeoutId);
      controller.abort();
    };
  }, [query, view]);

  const isCurrent =
    query.trim().length >= 2 && searchState.query === query.trim();
  return {
    isSearching:
      query.trim().length >= 2 && (!isCurrent || searchState.loading),
    matchingOrderIds: isCurrent
      ? searchState.matchingOrderIds
      : new Set<string>(),
  };
}

function AsyncOrderDialog({
  error,
  onClose,
  title,
}: {
  error?: string;
  onClose: () => void;
  title: string;
}) {
  const titleId = useId();
  const descriptionId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  useAccessibleDialog(dialogRef, closeButtonRef, false, onClose);

  return (
    <DialogShell
      title={title}
      titleId={titleId}
      descriptionId={descriptionId}
      dialogRef={dialogRef}
      closeButtonRef={closeButtonRef}
      isPending={false}
      onClose={onClose}
    >
      <div className="p-5" id={descriptionId}>
        {error ? (
          <div role="alert" className="rounded-xl border border-red-200 bg-red-50 p-4 text-sm font-semibold text-red-900">
            {error}
          </div>
        ) : (
          <div aria-label="Carregando pedido" className="space-y-3">
            <div className="h-4 w-2/5 animate-pulse rounded bg-slate-200" />
            <div className="h-20 animate-pulse rounded-xl bg-slate-100" />
            <div className="h-20 animate-pulse rounded-xl bg-slate-100" />
          </div>
        )}
      </div>
    </DialogShell>
  );
}

// Small confirmation at the top: never covers the order list, hides itself.
const orderFeedbackDurationMs = 6000;

function OrderFeedbackToast({
  message,
  onClose,
}: {
  message: string;
  onClose: () => void;
}) {
  const onCloseRef = useRef(onClose);

  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    const timeout = window.setTimeout(
      () => onCloseRef.current(),
      orderFeedbackDurationMs,
    );
    return () => window.clearTimeout(timeout);
  }, [message]);

  return (
    <div
      role="status"
      className="fixed top-[calc(max(0.5rem,env(safe-area-inset-top))+3.75rem)] right-3 left-3 z-[120] mx-auto flex max-w-sm items-center gap-2 rounded-full border border-emerald-300 bg-emerald-50 py-1.5 pr-1.5 pl-3 text-sm font-semibold text-emerald-950 shadow-lg lg:top-auto lg:right-5 lg:bottom-[calc(1rem+env(safe-area-inset-bottom))] lg:left-auto lg:max-w-md lg:rounded-xl lg:py-3 lg:pl-4"
    >
      <CheckIcon aria-hidden="true" className="size-4 shrink-0 text-emerald-700" />
      <span className="line-clamp-2 min-w-0 flex-1 leading-5">{message}</span>
      <button
        type="button"
        aria-label="Fechar confirmação"
        onClick={onClose}
        className="nk-focus flex size-9 shrink-0 items-center justify-center rounded-full text-emerald-900 hover:bg-emerald-100"
      >
        <CloseIcon className="size-4" />
      </button>
    </div>
  );
}

function OrderDetailPendingPanel({
  error,
  onClose,
}: {
  error?: string;
  onClose: () => void;
}) {
  return (
    <aside
      data-testid="supplier-order-detail-pending"
      aria-live="polite"
      className="fixed right-3 bottom-[calc(1rem+env(safe-area-inset-bottom))] left-3 z-[90] mx-auto max-w-md rounded-2xl border border-brand-charcoal/15 bg-surface p-4 shadow-[0_20px_60px_-28px_rgba(0,0,0,0.7)] lg:right-5 lg:left-auto lg:w-full"
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <p className="text-sm font-black text-text-primary">
            {error ? "Pedido indisponível" : "Carregando pedido"}
          </p>
          {error ? (
            <p role="alert" className="mt-1 text-sm font-semibold text-red-800">
              {error}
            </p>
          ) : (
            <div aria-label="Carregando pedido" className="mt-3 space-y-2">
              <div className="h-3 w-2/5 animate-pulse rounded bg-slate-200" />
              <div className="h-10 animate-pulse rounded-xl bg-slate-100" />
            </div>
          )}
        </div>
        <button
          type="button"
          aria-label="Cancelar carregamento do pedido"
          onClick={onClose}
          className="nk-focus inline-flex size-10 shrink-0 items-center justify-center rounded-xl border border-border-neutral text-text-primary"
        >
          <CloseIcon className="size-5" />
        </button>
      </div>
    </aside>
  );
}

function ActiveSupplierOrdersWorkspace({
  data,
  initialOrderId,
}: {
  data: SupplierOrderSummariesData;
  initialOrderId: string | null;
}) {
  const router = useRouter();
  const workspace = useSemanticWorkspaceState("pedidos:active", {
    ...orderWorkspaceDefaults, statusFilter: "ALL" as StatusFilter, closureFilter: "ALL" as HistoryClosureFilter,
    periodFilter: "ALL" as PeriodFilter, sort: "RECENT" as OrderSort,
  }, initialOrderId ? { selectedOrderId: initialOrderId } : undefined);
  const { search, statusFilter, periodFilter, sort, filtersOpen, selectedOrderId } = workspace.state;
  const setSearch = (value: SetStateAction<string>) => workspace.setState(current => ({ ...current, search: typeof value === "function" ? value(current.search) : value }));
  const setStatusFilter = (value: SetStateAction<StatusFilter>) => workspace.setState(current => ({ ...current, statusFilter: typeof value === "function" ? value(current.statusFilter) : value }));
  const setPeriodFilter = (value: SetStateAction<PeriodFilter>) => workspace.setState(current => ({ ...current, periodFilter: typeof value === "function" ? value(current.periodFilter) : value }));
  const setSort = (value: SetStateAction<OrderSort>) => workspace.setState(current => ({ ...current, sort: typeof value === "function" ? value(current.sort) : value }));
  const setFiltersOpen = (value: SetStateAction<boolean>) => workspace.setState(current => ({ ...current, filtersOpen: typeof value === "function" ? value(current.filtersOpen) : value }));
  const updateWorkspace = workspace.setState;
  const setSelectedOrderId = useCallback((value: SetStateAction<string | null>) => updateWorkspace(current => ({ ...current, selectedOrderId: typeof value === "function" ? value(current.selectedOrderId) : value })), [updateWorkspace]);
  useWorkspaceScroll("pedidos:active", { ...orderWorkspaceDefaults, sort: "RECENT" });
  const [editingOrderId, setEditingOrderId] = useState<string | null>(null);
  const [creatingOrder, setCreatingOrder] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [detailReloadKey, setDetailReloadKey] = useState(0);
  const mutationPending = useRouteMutationPending();
  useSemanticTransient(creatingOrder || editingOrderId !== null, () => {
    setCreatingOrder(false);
    setEditingOrderId(null);
  }, mutationPending);
  useRouteTransientCleanup(() => {
    setEditingOrderId(null);
    setCreatingOrder(false);
    setFeedback(null);
    // selectedOrderId, filters, sort and scroll belong to Workspace State.
  });
  const [finalizedOrderIds, setFinalizedOrderIds] = useState<Set<string>>(() => new Set());
  const detailState = useSupplierOrderDetail(
    selectedOrderId,
    selectedOrderId && finalizedOrderIds.has(selectedOrderId) ? "history" : "active",
    detailReloadKey,
  );
  const [catalogState, setCatalogState] = useState<
    AsyncDataState<SupplierOrderCatalog>
  >({ status: "idle", data: null, error: null });
  const normalizedQuery = normalizeSearch(search.trim());
  const { isSearching, matchingOrderIds } = useSupplierOrderSearch(
    search,
    "active",
  );
  const editingOrder =
    editingOrderId && detailState.status === "ready"
      ? detailState.data.order
      : null;

  const loadCatalog = useCallback(() => {
    if (catalogState.status !== "idle") return;
    setCatalogState({ status: "loading", data: null, error: null });
    void fetch("/api/supplier-orders/catalog", {
      cache: "no-store",
    })
      .then(async (response) => {
        const payload = (await response.json()) as
          | SupplierOrderCatalog
          | { error?: string };
        if (!response.ok || !("physicalItems" in payload)) {
          throw new Error(
            "error" in payload && payload.error
              ? payload.error
              : "Não foi possível carregar o catálogo agora.",
          );
        }
        setCatalogState({ status: "ready", data: payload, error: null });
      })
      .catch((error: unknown) => {
        setCatalogState({
          status: "error",
          data: null,
          error:
            error instanceof Error
              ? error.message
              : "Não foi possível carregar o catálogo agora.",
        });
      });
  }, [catalogState.status]);

  const indicators = useMemo(
    () => ({
      pending: data.summaries.filter((order) => order.status === "PENDING")
        .length,
      partial: data.summaries.filter((order) => order.status === "PARTIAL")
        .length,
      completed: data.summaries.filter(
        (order) => order.status === "COMPLETED",
      ).length,
      waiting: data.summaries.reduce(
        (total, order) => total + order.waitingPickupQuantity,
        0,
      ),
    }),
    [data.summaries],
  );

  const filteredOrders = useMemo(() => {
    const result = data.summaries.filter((order) => {
      if (statusFilter !== "ALL" && order.status !== statusFilter) {
        return false;
      }

      if (!orderMatchesPeriod(order.orderDate, periodFilter)) {
        return false;
      }

      if (!normalizedQuery) {
        return true;
      }

      return (
        normalizeSearch(order.negotiationNumber).includes(normalizedQuery) ||
        matchingOrderIds.has(order.id)
      );
    });

    return result.sort((first, second) => {
      const firstHasReadyPickup = first.readyWaitingPickupQuantity > 0;
      const secondHasReadyPickup = second.readyWaitingPickupQuantity > 0;

      if (firstHasReadyPickup !== secondHasReadyPickup) {
        return firstHasReadyPickup ? -1 : 1;
      }

      if (sort === "NUMBER") {
        return compareText(first.negotiationNumber, second.negotiationNumber);
      }

      const dateDifference =
        new Date(`${first.orderDate}T00:00:00`).getTime() -
        new Date(`${second.orderDate}T00:00:00`).getTime();
      const createdDifference =
        new Date(first.createdAt).getTime() -
        new Date(second.createdAt).getTime();

      return sort === "OLDEST"
        ? dateDifference || createdDifference
        : -(dateDifference || createdDifference);
    });
  }, [
    data.summaries,
    matchingOrderIds,
    normalizedQuery,
    periodFilter,
    sort,
    statusFilter,
  ]);

  const activeFilterCount =
    (statusFilter !== "ALL" ? 1 : 0) +
    (periodFilter !== "ALL" ? 1 : 0);
  const hasAnyOrders = data.summaries.length > 0;

  const handleMutated = useCallback(
    (message: string, orderId?: string) => {
      setFeedback(message);
      if (orderId) {
        setSelectedOrderId(orderId);
        setDetailReloadKey((current) => current + 1);
      }
      router.refresh();
    },
    [router, setSelectedOrderId],
  );

  function openOrder(orderId: string) {
    setSelectedOrderId(orderId);
    setEditingOrderId(null);
    setCreatingOrder(false);
  }

  return (
    <>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 items-start gap-3">
          <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-brand-charcoal text-brand-gold">
            <OrdersIcon className="size-5" />
          </span>
          <div>
            <p className="text-[0.68rem] font-black tracking-[0.16em] text-brand-gold-ink uppercase">
              Fornecedores
            </p>
            <h1 className="text-2xl font-black tracking-tight text-text-primary sm:text-3xl">
              Pedidos
            </h1>
            <p className="mt-1 text-sm font-semibold text-text-muted">
              Acompanhe negociações e retiradas no fornecedor.
            </p>
          </div>
        </div>
        <button
          type="button"
          disabled={mutationPending}
          onClick={() => {
            loadCatalog();
            setCreatingOrder(true);
            setSelectedOrderId(null);
            setEditingOrderId(null);
          }}
          className="nk-focus inline-flex min-h-12 items-center gap-2 rounded-xl bg-brand-charcoal px-4 text-sm font-black text-white transition hover:bg-brand-charcoal-soft"
        >
          <PlusIcon className="size-5" />
          Novo pedido
        </button>
      </div>

      <OrdersViewTabs view="active" />

      <section
        className="mt-3 hidden grid-cols-2 gap-2 sm:mt-4 sm:grid lg:grid-cols-4"
        aria-label="Indicadores de pedidos"
      >
        {[
          ["Pendentes", indicators.pending, "bg-amber-50 border-amber-200"],
          ["Parciais", indicators.partial, "bg-sky-50 border-sky-200"],
          [
            "Concluídos",
            indicators.completed,
            "bg-emerald-50 border-emerald-200",
          ],
          [
            "Itens aguardando retirada",
            indicators.waiting,
            "bg-violet-50 border-violet-200",
          ],
        ].map(([label, value, className]) => (
          <article
            key={String(label)}
            className={`rounded-xl border p-2.5 sm:rounded-2xl sm:p-3 ${className}`}
          >
            <p className="text-[0.65rem] font-black tracking-wide text-text-muted uppercase">
              {label}
            </p>
            <p className="mt-0.5 font-mono text-xl font-black text-text-primary sm:mt-1 sm:text-2xl">
              {quantityFormatter.format(Number(value))}
            </p>
          </article>
        ))}
      </section>

      <section className="mt-3 rounded-2xl border border-border-neutral bg-surface p-3 sm:mt-4 sm:p-4">
        <div className="flex flex-col gap-2 sm:flex-row">
          <label className="relative min-w-0 flex-1">
            <span className="sr-only">Pesquisar pedido</span>
            <SearchIcon className="pointer-events-none absolute top-1/2 left-3 size-5 -translate-y-1/2 text-text-muted" />
            <input
              type="search"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="Pesquisar pedido, item ou código..."
              className="nk-focus h-12 w-full rounded-xl border border-border-neutral bg-white pr-3 pl-10 text-base font-semibold text-text-primary sm:text-sm"
            />
          </label>
          <button
            type="button"
            aria-expanded={filtersOpen}
            aria-controls="supplier-order-filters"
            onClick={() => setFiltersOpen((current) => !current)}
            className="nk-focus hidden min-h-12 items-center justify-center gap-2 rounded-xl border border-border-neutral bg-white px-4 text-sm font-black text-text-primary transition hover:bg-app-background sm:inline-flex"
          >
            Filtros
            {activeFilterCount > 0 ? (
              <span className="rounded-full bg-brand-gold px-2 py-0.5 text-xs text-brand-charcoal">
                {activeFilterCount}
              </span>
            ) : null}
          </button>
        </div>

        <MobileOrderShortcuts
          label="Situação dos pedidos"
          options={[
            { value: "ALL" as StatusFilter, label: "Todos" },
            { value: "PENDING" as StatusFilter, label: "Pendentes", count: indicators.pending },
            { value: "PARTIAL" as StatusFilter, label: "Parciais", count: indicators.partial },
            { value: "COMPLETED" as StatusFilter, label: "Concluídos", count: indicators.completed },
          ]}
          value={statusFilter}
          onChange={setStatusFilter}
          filtersOpen={filtersOpen}
          onToggleFilters={() => setFiltersOpen((current) => !current)}
          controlsId="supplier-order-filters"
          extraFilterCount={periodFilter !== "ALL" ? 1 : 0}
        />

        {isSearching ? (
          <p role="status" className="mt-2 text-base font-semibold text-text-muted sm:text-xs">
            Pesquisando nos itens dos pedidos…
          </p>
        ) : null}

        {filtersOpen ? (
          <div
            id="supplier-order-filters"
            className="mt-3 grid gap-3 border-t border-border-neutral pt-3 lg:grid-cols-[1fr_auto_auto]"
          >
            <div className="hidden sm:block">
              <p className="mb-1.5 text-[0.65rem] font-black tracking-wide text-text-muted uppercase">
                Status
              </p>
              <div className="flex flex-wrap gap-1.5">
                {[
                  ["ALL", "Todos"],
                  ["PENDING", "Pendentes"],
                  ["PARTIAL", "Parciais"],
                  ["COMPLETED", "Concluídos"],
                ].map(([value, label]) => (
                  <button
                    key={value}
                    type="button"
                    aria-pressed={statusFilter === value}
                    onClick={() => setStatusFilter(value as StatusFilter)}
                    className={`nk-focus min-h-10 rounded-xl px-3 text-xs font-black transition ${
                      statusFilter === value
                        ? "bg-brand-charcoal text-white"
                        : "border border-border-neutral bg-white text-text-muted hover:bg-app-background"
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>
            <label>
              <span className="mb-1.5 block text-base font-bold text-text-primary sm:text-[0.65rem] sm:font-black sm:tracking-wide sm:text-text-muted sm:uppercase">
                Período
              </span>
              <select
                value={periodFilter}
                onChange={(event) =>
                  setPeriodFilter(event.target.value as PeriodFilter)
                }
                className="nk-focus h-12 w-full rounded-xl border border-border-neutral bg-white px-3 text-base font-bold text-text-primary sm:h-11 sm:text-sm lg:w-48"
              >
                <option value="ALL">Todos os períodos</option>
                <option value="7">Últimos 7 dias</option>
                <option value="30">Últimos 30 dias</option>
                <option value="90">Últimos 90 dias</option>
                <option value="MONTH">Este mês</option>
              </select>
            </label>
            <label>
              <span className="mb-1.5 block text-base font-bold text-text-primary sm:text-[0.65rem] sm:font-black sm:tracking-wide sm:text-text-muted sm:uppercase">
                Ordenação
              </span>
              <select
                value={sort}
                onChange={(event) =>
                  setSort(event.target.value as OrderSort)
                }
                className="nk-focus h-12 w-full rounded-xl border border-border-neutral bg-white px-3 text-base font-bold text-text-primary sm:h-11 sm:text-sm lg:w-44"
              >
                <option value="RECENT">Mais recentes</option>
                <option value="OLDEST">Mais antigos</option>
                <option value="NUMBER">Nº do pedido</option>
              </select>
            </label>
          </div>
        ) : null}
      </section>

      {!hasAnyOrders ? (
        <section className="mt-4 rounded-2xl border border-dashed border-border-neutral bg-surface px-5 py-10 text-center">
          <OrdersIcon className="mx-auto size-10 text-brand-gold-dark" />
          <h2 className="mt-3 text-xl font-black text-text-primary">
            Nenhum pedido cadastrado.
          </h2>
          <p className="mt-1 text-sm font-semibold text-text-muted">
            Crie o primeiro pedido para acompanhar as retiradas no fornecedor.
          </p>
          <button
            type="button"
            disabled={mutationPending}
            onClick={() => {
              loadCatalog();
              setCreatingOrder(true);
            }}
            className="nk-focus mt-4 inline-flex min-h-12 items-center gap-2 rounded-xl bg-brand-charcoal px-5 text-sm font-black text-white"
          >
            <PlusIcon className="size-5" />
            Novo pedido
          </button>
        </section>
      ) : filteredOrders.length === 0 ? (
        <section className="mt-4 rounded-2xl border border-dashed border-border-neutral bg-surface px-5 py-10 text-center">
          <h2 className="text-lg font-black text-text-primary">
            Nenhum pedido encontrado com os filtros atuais.
          </h2>
          <button
            type="button"
            onClick={() => {
              setSearch("");
              setStatusFilter("ALL");
              setPeriodFilter("ALL");
            }}
            className="nk-focus mt-3 min-h-12 rounded-xl border border-border-neutral px-4 text-base font-black text-text-primary sm:min-h-11 sm:text-sm"
          >
            Limpar filtros
          </button>
        </section>
      ) : (
        <>
          <OrderMobileCards orders={filteredOrders} view="active" onOpen={openOrder} />
        <div className="mt-3 hidden max-w-full overflow-hidden rounded-2xl border border-border-neutral bg-surface sm:mt-4 sm:block sm:overflow-x-auto">

            <table className="hidden w-full min-w-[680px] border-collapse text-left sm:table">
              <thead className="bg-brand-charcoal text-white">
                <tr>
                  <th
                    scope="col"
                    className="px-2 py-2.5 text-xs font-black tracking-wide uppercase sm:px-4 sm:py-3"
                  >
                    Data
                  </th>
                  <th
                    scope="col"
                    className="px-2 py-2.5 text-xs font-black tracking-wide uppercase sm:px-4 sm:py-3"
                  >
                    <span className="sm:hidden">Pedido</span>
                    <span className="hidden sm:inline">Nº do pedido</span>
                  </th>
                  <th
                    scope="col"
                    className="px-2 py-2.5 text-xs font-black tracking-wide uppercase sm:px-4 sm:py-3"
                  >
                    <span className="sm:hidden">Itens</span>
                    <span className="hidden sm:inline">Total de itens</span>
                  </th>
                  <th
                    scope="col"
                    className="px-2 py-2.5 text-xs font-black tracking-wide uppercase sm:px-4 sm:py-3"
                  >
                    Status
                  </th>
                  <th
                    scope="col"
                    className="px-2 py-2.5 text-xs font-black tracking-wide uppercase sm:px-4 sm:py-3"
                  >
                    Progresso
                  </th>
                </tr>
              </thead>
              <tbody>
                {filteredOrders.map((order) => (
                  <tr
                    key={order.id}
                    role="button"
                    tabIndex={0}
                    aria-label={`Abrir pedido ${order.negotiationNumber}`}
                    onClick={() => openOrder(order.id)}
                    onKeyDown={(event) => {
                      if (event.key === "Enter" || event.key === " ") {
                        event.preventDefault();
                        openOrder(order.id);
                      }
                    }}
                    className="nk-focus cursor-pointer border-t border-border-neutral transition hover:bg-brand-gold-soft/30 focus:bg-brand-gold-soft/30"
                  >
                    <td className="px-2 py-2.5 text-sm font-bold text-text-primary sm:px-4 sm:py-3">
                      <span className="sm:hidden">
                        {formatCompactOrderDate(order.orderDate)}
                      </span>
                      <span className="hidden sm:inline">
                        {formatOrderDate(order.orderDate)}
                      </span>
                    </td>
                    <td className="px-2 py-2.5 font-mono text-sm font-black text-text-primary sm:px-4 sm:py-3">
                      {order.negotiationNumber}
                    </td>
                    <td className="px-2 py-2.5 text-sm text-text-primary sm:px-4 sm:py-3">
                      <strong>
                        {quantityFormatter.format(order.orderedQuantity)} un.
                      </strong>
                      <span className="block text-xs font-semibold text-text-muted">
                        {formatCount(order.lineCount, "item", "itens")}
                      </span>
                    </td>
                    <td className="px-2 py-2.5 sm:px-4 sm:py-3">
                      <StatusBadge status={order.status} />
                      <div className="mt-1">
                        <SafisaPickupBadge order={order} />
                      </div>
                      {order.status === "COMPLETED" ? (
                        <span className="mt-1 block text-[0.68rem] font-bold text-emerald-800">
                          Aguardando finalização
                        </span>
                      ) : null}
                    </td>
                    <td className="px-2 py-2.5 sm:px-4 sm:py-3">
                      <PickupProgress order={order} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}

      {creatingOrder && catalogState.status === "ready" ? (
        <OrderFormDialog
          mode="CREATE"
          order={null}
          initialItems={[]}
          events={[]}
          catalog={catalogState.data}
          onClose={() => setCreatingOrder(false)}
          onStale={(message) => {
            setCreatingOrder(false);
            setFeedback(message);
            router.refresh();
          }}
          onSaved={(_orderId, message) => {
            setCreatingOrder(false);
            handleMutated(message);
          }}
        />
      ) : null}

      {creatingOrder && catalogState.status !== "ready" ? (
        <AsyncOrderDialog
          title="Preparando novo pedido"
          error={catalogState.error ?? undefined}
          onClose={() => {
            setCreatingOrder(false);
            if (catalogState.status === "error") {
              setCatalogState({ status: "idle", data: null, error: null });
            }
          }}
        />
      ) : null}

      {editingOrder &&
      catalogState.status === "ready" &&
      detailState.status === "ready" ? (
        <OrderFormDialog
          key={`${editingOrder.id}:${editingOrder.updatedAt}`}
          mode="EDIT"
          order={editingOrder}
          initialItems={detailState.data.items}
          events={detailState.data.events}
          catalog={catalogState.data}
          onClose={() => setEditingOrderId(null)}
          onStale={(message) => {
            setEditingOrderId(null);
            setFeedback(message);
            setDetailReloadKey((value) => value + 1);
            router.refresh();
          }}
          onSaved={(orderId, message) => {
            setEditingOrderId(null);
            handleMutated(message, orderId);
          }}
        />
      ) : null}

      {editingOrderId && (!editingOrder || catalogState.status !== "ready") ? (
        <AsyncOrderDialog
          title="Preparando edição"
          error={
            detailState.status === "error"
              ? detailState.error
              : catalogState.error ?? undefined
          }
          onClose={() => {
            setEditingOrderId(null);
            if (catalogState.status === "error") {
              setCatalogState({ status: "idle", data: null, error: null });
            }
          }}
        />
      ) : null}

      {selectedOrderId && !editingOrderId && detailState.status === "loading" ? (
        <OrderDetailPendingPanel
          onClose={() => setSelectedOrderId(null)}
        />
      ) : null}

      {selectedOrderId && !editingOrderId && detailState.status === "error" ? (
        <OrderDetailPendingPanel
          error={detailState.error}
          onClose={() => setSelectedOrderId(null)}
        />
      ) : null}

      {selectedOrderId && !editingOrderId && detailState.status === "ready" ? (
        <OrderDetailsDialog
          key={`${detailState.data.order.id}:${detailState.data.order.updatedAt}`}
          order={detailState.data.order}
          items={detailState.data.items}
          readOnly={detailState.data.order.isInHistory}
          onClose={() => setSelectedOrderId(null)}
          onEdit={() => {
            loadCatalog();
            setEditingOrderId(detailState.data.order.id);
          }}
          onFinalized={(message) => {
            setFinalizedOrderIds(ids => new Set(ids).add(detailState.data.order.id));
            setSelectedOrderId(null);
            handleMutated(
              message ?? "Pedido finalizado e movido para o Histórico.",
            );
          }}
          onMutated={(message) =>
            handleMutated(message, detailState.data.order.id)
          }
          onStale={(message) => {
            setFeedback(message);
            setDetailReloadKey((current) => current + 1);
            router.refresh();
          }}
        />
      ) : null}

      {feedback ? (
        <OrderFeedbackToast
          message={feedback}
          onClose={() => setFeedback(null)}
        />
      ) : null}
    </>
  );
}

function HistorySupplierOrdersWorkspace({
  data,
  initialOrderId,
}: {
  data: SupplierOrderSummariesData;
  initialOrderId: string | null;
}) {
  const router = useRouter();
  const workspace = useSemanticWorkspaceState("pedidos:history", {
    ...orderWorkspaceDefaults, statusFilter: "ALL" as StatusFilter, closureFilter: "ALL" as HistoryClosureFilter,
    periodFilter: "ALL" as PeriodFilter, sort: "CLOSED_RECENT" as HistorySort,
  }, initialOrderId ? { selectedOrderId: initialOrderId } : undefined);
  const { search, closureFilter, periodFilter, sort, filtersOpen, selectedOrderId } = workspace.state;
  const setSearch = (value: SetStateAction<string>) => workspace.setState(current => ({ ...current, search: typeof value === "function" ? value(current.search) : value }));
  const setClosureFilter = (value: SetStateAction<HistoryClosureFilter>) => workspace.setState(current => ({ ...current, closureFilter: typeof value === "function" ? value(current.closureFilter) : value }));
  const setPeriodFilter = (value: SetStateAction<PeriodFilter>) => workspace.setState(current => ({ ...current, periodFilter: typeof value === "function" ? value(current.periodFilter) : value }));
  const setSort = (value: SetStateAction<HistorySort>) => workspace.setState(current => ({ ...current, sort: typeof value === "function" ? value(current.sort) : value }));
  const setFiltersOpen = (value: SetStateAction<boolean>) => workspace.setState(current => ({ ...current, filtersOpen: typeof value === "function" ? value(current.filtersOpen) : value }));
  const updateWorkspace = workspace.setState;
  const setSelectedOrderId = useCallback((value: SetStateAction<string | null>) => updateWorkspace(current => ({ ...current, selectedOrderId: typeof value === "function" ? value(current.selectedOrderId) : value })), [updateWorkspace]);
  useWorkspaceScroll("pedidos:history", { ...orderWorkspaceDefaults, sort: "CLOSED_RECENT" });
  const [feedback, setFeedback] = useState<string | null>(null);
  const [detailReloadKey, setDetailReloadKey] = useState(0);
  useRouteTransientCleanup(() => { setFeedback(null); });
  const detailState = useSupplierOrderDetail(
    selectedOrderId,
    "history",
    detailReloadKey,
  );
  const normalizedQuery = normalizeSearch(search.trim());
  const { isSearching, matchingOrderIds } = useSupplierOrderSearch(
    search,
    "history",
  );
  const filteredOrders = useMemo(() => {
    const result = data.summaries.filter((order) => {
      if (
        closureFilter === "WAITING_STOCK" &&
        order.waitingStockQuantity <= 0
      ) {
        return false;
      }

      if (
        closureFilter !== "ALL" &&
        closureFilter !== "WAITING_STOCK" &&
        order.closureKind !== closureFilter
      ) {
        return false;
      }

      if (!historyOrderMatchesPeriod(order.closedAt, periodFilter)) {
        return false;
      }

      if (!normalizedQuery) {
        return true;
      }

      return (
        normalizeSearch(order.negotiationNumber).includes(normalizedQuery) ||
        matchingOrderIds.has(order.id)
      );
    });

    return result.sort((first, second) => {
      if (sort === "NUMBER") {
        return compareText(first.negotiationNumber, second.negotiationNumber);
      }

      if (sort === "ORDER_RECENT") {
        return (
          new Date(`${second.orderDate}T00:00:00`).getTime() -
            new Date(`${first.orderDate}T00:00:00`).getTime() ||
          new Date(second.createdAt).getTime() -
            new Date(first.createdAt).getTime()
        );
      }

      const firstClosed = first.closedAt
        ? new Date(first.closedAt).getTime()
        : 0;
      const secondClosed = second.closedAt
        ? new Date(second.closedAt).getTime()
        : 0;
      return sort === "CLOSED_OLDEST"
        ? firstClosed - secondClosed
        : secondClosed - firstClosed;
    });
  }, [
    closureFilter,
    data.summaries,
    matchingOrderIds,
    normalizedQuery,
    periodFilter,
    sort,
  ]);
  const indicators = useMemo(
    () => ({
      finalized: filteredOrders.filter(
        (order) => order.closureKind === "FINALIZED",
      ).length,
      cancelled: filteredOrders.filter(
        (order) => order.closureKind === "CANCELLED",
      ).length,
      waitingOrders: filteredOrders.filter(
        (order) => order.waitingStockQuantity > 0,
      ).length,
      waitingUnits: filteredOrders.reduce(
        (total, order) => total + order.waitingStockQuantity,
        0,
      ),
    }),
    [filteredOrders],
  );
  const activeFilterCount =
    (closureFilter !== "ALL" ? 1 : 0) +
    (periodFilter !== "ALL" ? 1 : 0);

  function openOrder(orderId: string) {
    setSelectedOrderId(orderId);
  }

  return (
    <div className="pb-20 sm:pb-24 lg:pb-28">
      <div className="flex min-w-0 items-start gap-3">
        <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-brand-charcoal text-brand-gold">
          <OrdersIcon className="size-5" />
        </span>
        <div>
          <p className="text-[0.68rem] font-black tracking-[0.16em] text-brand-gold-ink uppercase">
            Fornecedores
          </p>
          <h1 className="text-2xl font-black tracking-tight text-text-primary sm:text-3xl">
            Histórico de pedidos
          </h1>
          <p className="mt-1 text-sm font-semibold text-text-muted">
            Consulte pedidos finalizados e cancelados sem alterar seus dados.
          </p>
        </div>
      </div>

      <OrdersViewTabs view="history" />

      <section
        className="mt-3 hidden grid-cols-2 gap-2 sm:mt-4 sm:grid lg:grid-cols-4"
        aria-label="Indicadores do histórico filtrado"
      >
        {[
          ["Finalizados", indicators.finalized, "bg-emerald-50 border-emerald-200"],
          ["Cancelados", indicators.cancelled, "bg-red-50 border-red-200"],
          [
            "Com entrada pendente",
            indicators.waitingOrders,
            "bg-amber-50 border-amber-200",
          ],
          [
            "Unidades para entrada",
            indicators.waitingUnits,
            "bg-violet-50 border-violet-200",
          ],
        ].map(([label, value, className]) => (
          <article
            key={String(label)}
            className={`rounded-xl border p-2.5 sm:rounded-2xl sm:p-3 ${className}`}
          >
            <p className="text-[0.65rem] font-black tracking-wide text-text-muted uppercase">
              {label}
            </p>
            <p className="mt-0.5 font-mono text-xl font-black text-text-primary sm:mt-1 sm:text-2xl">
              {quantityFormatter.format(Number(value))}
            </p>
          </article>
        ))}
      </section>

      <section className="mt-3 rounded-2xl border border-border-neutral bg-surface p-3 sm:mt-4 sm:p-4">
        <div className="flex flex-col gap-2 sm:flex-row">
          <label className="relative min-w-0 flex-1">
            <span className="sr-only">Pesquisar no histórico</span>
            <SearchIcon className="pointer-events-none absolute top-1/2 left-3 size-5 -translate-y-1/2 text-text-muted" />
            <input
              type="search"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="Pesquisar pedido, item, modelo ou código..."
              className="nk-focus h-12 w-full rounded-xl border border-border-neutral bg-white pr-3 pl-10 text-base font-semibold text-text-primary sm:text-sm"
            />
          </label>
          <button
            type="button"
            aria-expanded={filtersOpen}
            aria-controls="supplier-order-history-filters"
            onClick={() => setFiltersOpen((current) => !current)}
            className="nk-focus hidden min-h-12 items-center justify-center gap-2 rounded-xl border border-border-neutral bg-white px-4 text-sm font-black text-text-primary transition hover:bg-app-background sm:inline-flex"
          >
            Filtros
            {activeFilterCount > 0 ? (
              <span className="rounded-full bg-brand-gold px-2 py-0.5 text-xs text-brand-charcoal">
                {activeFilterCount}
              </span>
            ) : null}
          </button>
        </div>

        <MobileOrderShortcuts
          label="Encerramento dos pedidos"
          options={[
            { value: "ALL" as HistoryClosureFilter, label: "Todos" },
            { value: "FINALIZED" as HistoryClosureFilter, label: "Finalizados" },
            { value: "CANCELLED" as HistoryClosureFilter, label: "Cancelados" },
            { value: "WAITING_STOCK" as HistoryClosureFilter, label: "Aguardando estoque" },
          ]}
          value={closureFilter}
          onChange={setClosureFilter}
          filtersOpen={filtersOpen}
          onToggleFilters={() => setFiltersOpen((current) => !current)}
          controlsId="supplier-order-history-filters"
          extraFilterCount={periodFilter !== "ALL" ? 1 : 0}
        />

        {isSearching ? (
          <p role="status" className="mt-2 text-base font-semibold text-text-muted sm:text-xs">
            Pesquisando nos itens dos pedidos…
          </p>
        ) : null}

        {filtersOpen ? (
          <div
            id="supplier-order-history-filters"
            className="mt-3 grid gap-3 border-t border-border-neutral pt-3 lg:grid-cols-[1fr_auto_auto]"
          >
            <div className="hidden sm:block">
              <p className="mb-1.5 text-[0.65rem] font-black tracking-wide text-text-muted uppercase">
                Encerramento
              </p>
              <div className="flex flex-wrap gap-1.5">
                {[
                  ["ALL", "Todos"],
                  ["FINALIZED", "Finalizados"],
                  ["CANCELLED", "Cancelados"],
                  ["WAITING_STOCK", "Aguardando estoque"],
                ].map(([value, label]) => (
                  <button
                    key={value}
                    type="button"
                    aria-pressed={closureFilter === value}
                    onClick={() =>
                      setClosureFilter(value as HistoryClosureFilter)
                    }
                    className={`nk-focus min-h-10 rounded-xl px-3 text-xs font-black transition ${
                      closureFilter === value
                        ? "bg-brand-charcoal text-white"
                        : "border border-border-neutral bg-white text-text-muted hover:bg-app-background"
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>
            <label>
              <span className="mb-1.5 block text-base font-bold text-text-primary sm:text-[0.65rem] sm:font-black sm:tracking-wide sm:text-text-muted sm:uppercase">
                Período de encerramento
              </span>
              <select
                value={periodFilter}
                onChange={(event) =>
                  setPeriodFilter(event.target.value as PeriodFilter)
                }
                className="nk-focus h-12 w-full rounded-xl border border-border-neutral bg-white px-3 text-base font-bold text-text-primary sm:h-11 sm:text-sm lg:w-48"
              >
                <option value="ALL">Todos os períodos</option>
                <option value="7">Últimos 7 dias</option>
                <option value="30">Últimos 30 dias</option>
                <option value="90">Últimos 90 dias</option>
                <option value="MONTH">Este mês</option>
              </select>
            </label>
            <label>
              <span className="mb-1.5 block text-base font-bold text-text-primary sm:text-[0.65rem] sm:font-black sm:tracking-wide sm:text-text-muted sm:uppercase">
                Ordenação
              </span>
              <select
                value={sort}
                onChange={(event) =>
                  setSort(event.target.value as HistorySort)
                }
                className="nk-focus h-12 w-full rounded-xl border border-border-neutral bg-white px-3 text-base font-bold text-text-primary sm:h-11 sm:text-sm lg:w-52"
              >
                <option value="CLOSED_RECENT">
                  Encerrados recentemente
                </option>
                <option value="CLOSED_OLDEST">Encerrados há mais tempo</option>
                <option value="ORDER_RECENT">Data do pedido recente</option>
                <option value="NUMBER">Nº do pedido</option>
              </select>
            </label>
          </div>
        ) : null}
      </section>

      {data.summaries.length === 0 ? (
        <section className="mt-4 rounded-2xl border border-dashed border-border-neutral bg-surface px-5 py-10 text-center">
          <OrdersIcon className="mx-auto size-10 text-brand-gold-dark" />
          <h2 className="mt-3 text-xl font-black text-text-primary">
            O Histórico ainda está vazio.
          </h2>
          <p className="mt-1 text-sm font-semibold text-text-muted">
            Pedidos finalizados ou cancelados aparecerão aqui.
          </p>
        </section>
      ) : filteredOrders.length === 0 ? (
        <section className="mt-4 rounded-2xl border border-dashed border-border-neutral bg-surface px-5 py-10 text-center">
          <h2 className="text-lg font-black text-text-primary">
            Nenhum pedido encontrado com os filtros atuais.
          </h2>
          <button
            type="button"
            onClick={() => {
              setSearch("");
              setClosureFilter("ALL");
              setPeriodFilter("ALL");
            }}
            className="nk-focus mt-3 min-h-12 rounded-xl border border-border-neutral px-4 text-base font-black text-text-primary sm:min-h-11 sm:text-sm"
          >
            Limpar filtros
          </button>
        </section>
      ) : (
        <>
          <OrderMobileCards orders={filteredOrders} view="history" onOpen={openOrder} />
        <div className="mt-3 hidden max-w-full overflow-hidden rounded-2xl border border-border-neutral bg-surface sm:mt-4 sm:block sm:overflow-x-auto">

          <table className="hidden w-full min-w-[760px] border-collapse text-left sm:table">
            <thead className="bg-brand-charcoal text-white">
              <tr>
                {[
                  "Data do pedido",
                  "Nº do pedido",
                  "Total de itens",
                  "Encerramento",
                  "Entrada no estoque",
                ].map((heading) => (
                  <th
                    key={heading}
                    scope="col"
                    className="px-4 py-3 text-xs font-black tracking-wide uppercase"
                  >
                    {heading}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {filteredOrders.map((order) => (
                <tr
                  key={order.id}
                  role="button"
                  tabIndex={0}
                  aria-label={`Abrir pedido ${order.negotiationNumber} no histórico`}
                  onClick={() => openOrder(order.id)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" || event.key === " ") {
                      event.preventDefault();
                      openOrder(order.id);
                    }
                  }}
                  className="nk-focus cursor-pointer border-t border-border-neutral transition hover:bg-brand-gold-soft/30 focus:bg-brand-gold-soft/30"
                >
                  <td className="px-4 py-3.5 text-sm font-bold text-text-primary">
                    {formatOrderDate(order.orderDate)}
                  </td>
                  <td className="px-4 py-3.5 font-mono text-sm font-black text-text-primary">
                    {order.negotiationNumber}
                  </td>
                  <td className="px-4 py-3.5 text-sm text-text-primary">
                    <strong>
                      {quantityFormatter.format(order.orderedQuantity)} un.
                    </strong>
                    <span className="block text-xs font-semibold text-text-muted">
                      {formatCount(order.lineCount, "item", "itens")}
                    </span>
                  </td>
                  <td className="px-4 py-3.5">
                    <ClosureBadge closureKind={order.closureKind} />
                    <span className="mt-1 block text-xs font-semibold text-text-muted">
                      {formatDateTime(order.closedAt)}
                    </span>
                  </td>
                  <td className="px-4 py-3.5 text-sm font-bold text-text-primary">
                    {order.waitingStockQuantity > 0
                      ? `${quantityFormatter.format(order.waitingStockQuantity)} para entrada`
                      : order.pickedQuantity > 0
                        ? "Concluída"
                        : "Não aplicável"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        </>
      )}

      {selectedOrderId && detailState.status === "loading" ? (
        <OrderDetailPendingPanel
          onClose={() => setSelectedOrderId(null)}
        />
      ) : null}

      {selectedOrderId && detailState.status === "error" ? (
        <OrderDetailPendingPanel
          error={detailState.error}
          onClose={() => setSelectedOrderId(null)}
        />
      ) : null}

      {selectedOrderId && detailState.status === "ready" ? (
        <OrderDetailsDialog
          key={`${detailState.data.order.id}:${detailState.data.order.updatedAt}`}
          order={detailState.data.order}
          items={detailState.data.items}
          readOnly
          onClose={() => setSelectedOrderId(null)}
          onEdit={() => undefined}
          onFinalized={() => undefined}
          onMutated={(message) => {
            setFeedback(message);
            setDetailReloadKey((current) => current + 1);
            router.refresh();
          }}
          onStale={(message) => {
            setFeedback(message);
            router.refresh();
          }}
        />
      ) : null}

      {feedback ? (
        <OrderFeedbackToast
          message={feedback}
          onClose={() => setFeedback(null)}
        />
      ) : null}
    </div>
  );
}

export function SupplierOrdersWorkspace({
  data,
  view,
  initialOrderId,
}: SupplierOrdersWorkspaceProps) {
  return <RouteMutationBoundary>{view === "history" ? (
    <HistorySupplierOrdersWorkspace
      key={initialOrderId ?? "history"}
      data={data}
      initialOrderId={initialOrderId}
    />
  ) : (
    <ActiveSupplierOrdersWorkspace
      key={initialOrderId ?? "active"}
      data={data}
      initialOrderId={initialOrderId}
    />
  )}</RouteMutationBoundary>;
}
