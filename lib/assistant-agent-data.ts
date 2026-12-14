// Read-only data the Assistant agent can consult. Everything here only reads
// through the signed-in user's Supabase session (RLS applies) and returns
// compact, already-computed numbers so the model never has to guess them.
import { consultAssistantSupplierOrders } from "@/lib/assistant-supplier-orders";
import type { SupplierOrderAssistantQuery } from "@/lib/ai/supplier-order-routing";
import { loadHistoryList, parseHistoryFilters } from "@/lib/history-data";
import { movementSourceLabels, movementTypeLabels, type MovementType } from "@/lib/history-types";
import { loadInventoryData } from "@/lib/inventory-data";
import type { InventoryData } from "@/lib/inventory-types";
import { loadSharedCatalogSnapshot } from "@/lib/shared-catalog";
import { fetchAllStatisticsRows } from "@/lib/statistics-pagination";
import { createClient } from "@/lib/supabase/server";

export class AssistantAgentDataError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AssistantAgentDataError";
  }
}

const saoPauloTimeZone = "America/Sao_Paulo";
const uuidPattern = /[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/gi;

export function normalizeAgentSearch(value: string) {
  return value.normalize("NFD").replace(/[̀-ͯ]/g, "").toLocaleLowerCase("pt-BR").trim();
}

// Also drops leading zeros of a number after letters: "mbf025" → "mbf25".
export function compactAgentSearch(value: string) {
  return normalizeAgentSearch(value).replace(/[^a-z0-9]/g, "").replace(/([a-z])0+(?=\d)/g, "$1");
}

// "MC 040", "mc040" and "MC-040" all match: spaces and punctuation are ignored.
function matchesSearch(search: string, values: Array<string | null | undefined>) {
  if (!search) return true;
  const compact = compactAgentSearch(search);
  return values.some((value) => {
    if (!value) return false;
    const normalized = normalizeAgentSearch(value);
    return normalized.includes(search) || (compact.length > 0 && compactAgentSearch(normalized).includes(compact));
  });
}

const stateLabels: Record<string, string> = {
  AVAILABLE: "ok",
  LOW: "baixo (no mínimo ou abaixo)",
  ZERO: "zerado",
  EMPTY: "zerado",
};

// ---------------------------------------------------------------------------
// Estoque atual
// ---------------------------------------------------------------------------

export type AgentStockKind = "SERVO" | "INSTALLATION_KIT" | "REPAIR_KIT" | "LOOSE_PART" | "CAIXA_COMPLETA" | "KIT_PRONTO";

export type AgentStockRow = {
  codigo: string;
  outros_codigos: string[];
  descricao: string;
  tipo: string;
  modelo: string | null;
  estoque: number;
  detalhe: string;
  minimo: number;
  situacao: string;
};

export type AgentStockQuery = {
  texto: string | null;
  tipo: AgentStockKind | null;
  situacao: "TODOS" | "BAIXO_OU_ZERADO" | "ZERADO";
  limite: number;
};

export function buildAgentStockRows(data: InventoryData): Array<AgentStockRow & { kind: AgentStockKind; state: string; search: Array<string | null> }> {
  const rows: Array<AgentStockRow & { kind: AgentStockKind; state: string; search: Array<string | null> }> = [];

  for (const item of data.physicalItems) {
    rows.push({
      kind: item.itemType,
      state: item.state,
      search: [item.code, item.description, item.model],
      codigo: item.code,
      outros_codigos: [],
      descricao: item.description,
      tipo: item.typeLabel,
      modelo: item.model,
      estoque: item.totalQuantity,
      detalhe: item.itemType === "SERVO" || item.itemType === "INSTALLATION_KIT"
        ? `${item.looseQuantity} sem kit/avulso + ${item.mountedQuantity} montado em Caixa completa${item.embeddedQuantity ? ` + ${item.embeddedQuantity} em kit pronto` : ""}`
        : `${item.looseQuantity} em estoque`,
      minimo: item.minimumStock,
      situacao: stateLabels[item.state] ?? item.state,
    });
  }

  for (const configuration of data.configurations) {
    if (!configuration.isActive) continue;
    const [codigo = configuration.servo.code, ...outros] = configuration.codes;
    rows.push({
      kind: "CAIXA_COMPLETA",
      state: configuration.state,
      search: [...configuration.codes, configuration.description, configuration.servo.code, configuration.servo.model, configuration.installationKit.code],
      codigo,
      outros_codigos: outros,
      descricao: configuration.description,
      tipo: "Caixa completa (servo + kit montados)",
      modelo: configuration.servo.model,
      estoque: configuration.assembledQuantity,
      detalhe: `Servo ${configuration.servo.code} + Kit ${configuration.installationKit.code}; servos sem kit disponíveis: ${configuration.servo.looseQuantity}; kits avulsos disponíveis: ${configuration.installationKit.looseQuantity}`,
      minimo: configuration.minimumStock,
      situacao: stateLabels[configuration.state] ?? configuration.state,
    });
  }

  for (const bundle of data.bundles) {
    if (!bundle.isActive) continue;
    const [codigo = bundle.description, ...outros] = bundle.codes;
    rows.push({
      kind: "KIT_PRONTO",
      state: bundle.state,
      search: [...bundle.codes, bundle.description],
      codigo,
      outros_codigos: outros,
      descricao: bundle.description,
      tipo: "Kit pronto",
      modelo: null,
      estoque: bundle.readyQuantity,
      detalhe: `Pode montar mais ${bundle.maximumAssemblable}; receita: ${bundle.recipe.map((component) => `${component.quantityPerBundle}x ${component.code}`).join(", ")}`,
      minimo: bundle.minimumStock,
      situacao: stateLabels[bundle.state] ?? bundle.state,
    });
  }

  return rows;
}

export function filterAgentStockRows(
  rows: ReturnType<typeof buildAgentStockRows>,
  query: AgentStockQuery,
) {
  const search = normalizeAgentSearch(query.texto ?? "");
  const filtered = rows.filter((row) =>
    (!query.tipo || row.kind === query.tipo) &&
    (query.situacao === "TODOS" ||
      (query.situacao === "ZERADO" && (row.state === "ZERO" || row.state === "EMPTY")) ||
      (query.situacao === "BAIXO_OU_ZERADO" && row.state !== "AVAILABLE")) &&
    matchesSearch(search, row.search),
  );
  return {
    total_encontrado: filtered.length,
    mostrando: Math.min(filtered.length, query.limite),
    itens: filtered.slice(0, query.limite).map((row) => ({
      codigo: row.codigo,
      outros_codigos: row.outros_codigos,
      descricao: row.descricao,
      tipo: row.tipo,
      modelo: row.modelo,
      estoque: row.estoque,
      detalhe: row.detalhe,
      minimo: row.minimo,
      situacao: row.situacao,
    })),
  };
}

async function loadInventoryOrThrow() {
  const result = await loadInventoryData();
  if (!result.data) throw new AssistantAgentDataError(result.error);
  return result.data;
}

export async function consultAgentStock(query: AgentStockQuery) {
  return filterAgentStockRows(buildAgentStockRows(await loadInventoryOrThrow()), query);
}

// ---------------------------------------------------------------------------
// Entradas / saídas por mês
// ---------------------------------------------------------------------------

const monthFormatter = new Intl.DateTimeFormat("en-CA", {
  timeZone: saoPauloTimeZone,
  year: "numeric",
  month: "2-digit",
});

export function saoPauloMonthKey(date: Date) {
  const parts = Object.fromEntries(monthFormatter.formatToParts(date).map((part) => [part.type, part.value]));
  return `${parts.year}-${parts.month}`;
}

function shiftMonth(key: string, delta: number) {
  const [year, month] = key.split("-").map(Number);
  const index = year * 12 + (month - 1) + delta;
  return `${Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, "0")}`;
}

// São Paulo has no daylight saving time since 2019, so months start at 03:00 UTC.
export function saoPauloMonthStartIso(key: string) {
  return new Date(`${key}-01T00:00:00-03:00`).toISOString();
}

export type AgentMovementLine = {
  batchId: string;
  target: { kind: "ITEM" | "CONFIGURATION" | "BUNDLE"; id: string };
  quantity: number;
};

export type AgentMovementBatch = {
  id: string;
  movementType: string;
  occurredAt: string;
  reversedBatchId: string | null;
};

export type AgentMonthlyTarget = {
  kind: "ITEM" | "CONFIGURATION" | "BUNDLE";
  id: string;
  codigo: string;
  outros_codigos: string[];
  descricao: string;
  tipo: string;
  estoque_atual: number;
  minimo: number;
  search: Array<string | null>;
};

export function aggregateMonthlyMovement(input: {
  direction: "INBOUND" | "OUTBOUND";
  months: number;
  now: Date;
  batches: AgentMovementBatch[];
  lines: AgentMovementLine[];
  targets: AgentMonthlyTarget[];
  texto: string | null;
  limite: number;
}) {
  const currentMonth = saoPauloMonthKey(input.now);
  const completeMonths = Array.from({ length: input.months }, (_, index) => shiftMonth(currentMonth, index - input.months));
  const allMonths = [...completeMonths, currentMonth];
  // A reversal cancels the original operation, so it never counts as a sale/entry.
  const reversed = new Set(
    input.batches.filter((batch) => batch.movementType === "REVERSAL" && batch.reversedBatchId)
      .map((batch) => batch.reversedBatchId as string),
  );
  const monthByBatch = new Map(
    input.batches
      .filter((batch) => batch.movementType === input.direction && !reversed.has(batch.id))
      .map((batch) => [batch.id, saoPauloMonthKey(new Date(batch.occurredAt))]),
  );
  const targetByKey = new Map(input.targets.map((target) => [`${target.kind}:${target.id}`, target]));
  const quantities = new Map<string, Map<string, number>>();

  for (const line of input.lines) {
    const month = monthByBatch.get(line.batchId);
    if (!month || !allMonths.includes(month)) continue;
    const key = `${line.target.kind}:${line.target.id}`;
    const byMonth = quantities.get(key) ?? new Map<string, number>();
    byMonth.set(month, (byMonth.get(month) ?? 0) + line.quantity);
    quantities.set(key, byMonth);
  }

  const search = normalizeAgentSearch(input.texto ?? "");
  const rows = [...quantities.entries()]
    .map(([key, byMonth]) => {
      const target = targetByKey.get(key);
      const completeTotal = completeMonths.reduce((sum, month) => sum + (byMonth.get(month) ?? 0), 0);
      return {
        target,
        codigo: target?.codigo ?? "(item removido do catálogo)",
        outros_codigos: target?.outros_codigos ?? [],
        descricao: target?.descricao ?? "",
        tipo: target?.tipo ?? "",
        estoque_atual: target?.estoque_atual ?? null,
        minimo: target?.minimo ?? null,
        por_mes: Object.fromEntries(allMonths.map((month) => [month, byMonth.get(month) ?? 0])),
        total_meses_completos: completeTotal,
        media_mensal_meses_completos: Math.round((completeTotal / input.months) * 10) / 10,
        mes_atual_parcial: byMonth.get(currentMonth) ?? 0,
      };
    })
    .filter((row) => !search || (row.target ? matchesSearch(search, row.target.search) : false))
    .sort((left, right) =>
      right.total_meses_completos + right.mes_atual_parcial - (left.total_meses_completos + left.mes_atual_parcial) ||
      left.codigo.localeCompare(right.codigo, "pt-BR"));

  const totalsByMonth = Object.fromEntries(allMonths.map((month) => [
    month,
    rows.reduce((sum, row) => sum + row.por_mes[month], 0),
  ]));

  return {
    tipo: input.direction === "OUTBOUND" ? "saídas externas (vendas/envios)" : "entradas externas",
    meses_completos: completeMonths,
    mes_atual_parcial: currentMonth,
    observacao: "Montagem e desmontagem internas não contam. Operações revertidas foram descontadas. A média usa só os meses completos.",
    total_por_mes: totalsByMonth,
    total_encontrado: rows.length,
    mostrando: Math.min(rows.length, input.limite),
    itens: rows.slice(0, input.limite).map((row) => {
      const { target, ...rest } = row;
      void target;
      return rest;
    }),
  };
}

export function buildAgentMonthlyTargets(
  data: InventoryData,
): AgentMonthlyTarget[] {
  return [
    ...data.physicalItems.map((item) => ({
      kind: "ITEM" as const,
      id: item.id,
      codigo: item.code,
      outros_codigos: [],
      descricao: item.description,
      tipo: item.itemType === "SERVO" ? "Servo (vendido sem kit)" : item.itemType === "INSTALLATION_KIT" ? "Kit de instalação avulso" : item.typeLabel,
      estoque_atual: item.itemType === "SERVO" || item.itemType === "INSTALLATION_KIT" ? item.looseQuantity : item.totalQuantity,
      minimo: item.minimumStock,
      search: [item.code, item.description, item.model],
    })),
    ...data.configurations.map((configuration) => ({
      kind: "CONFIGURATION" as const,
      id: configuration.id,
      codigo: configuration.codes[0] ?? configuration.servo.code,
      outros_codigos: configuration.codes.slice(1),
      descricao: configuration.description,
      tipo: "Caixa completa (servo + kit)",
      estoque_atual: configuration.assembledQuantity,
      minimo: configuration.minimumStock,
      search: [...configuration.codes, configuration.description, configuration.servo.code, configuration.servo.model, configuration.installationKit.code],
    })),
    ...data.bundles.map((bundle) => ({
      kind: "BUNDLE" as const,
      id: bundle.id,
      codigo: bundle.codes[0] ?? bundle.description,
      outros_codigos: bundle.codes.slice(1),
      descricao: bundle.description,
      tipo: "Kit pronto",
      estoque_atual: bundle.readyQuantity,
      minimo: bundle.minimumStock,
      search: [...bundle.codes, bundle.description],
    })),
  ];
}

type BatchRow = { id: string; movement_type: string; occurred_at: string; reversed_batch_id: string | null };
type BatchLineRow = { batch_id: string; item_id: string | null; commercial_configuration_code_id: string | null; quantity: number };
type BundleLineRow = { batch_id: string; bundle_id: string; quantity: number };

function chunks<T>(values: T[], size = 100) {
  const result: T[][] = [];
  for (let index = 0; index < values.length; index += size) result.push(values.slice(index, index + size));
  return result;
}

export async function consultAgentMonthlyMovement(query: {
  direction: "INBOUND" | "OUTBOUND";
  months: number;
  texto: string | null;
  limite: number;
}, now = new Date()) {
  const supabase = await createClient();
  const firstMonth = shiftMonth(saoPauloMonthKey(now), -query.months);
  const [inventory, snapshot, batchesResult] = await Promise.all([
    loadInventoryOrThrow(),
    loadSharedCatalogSnapshot(),
    fetchAllStatisticsRows<BatchRow>((from, to) =>
      supabase
        .from("movement_batches")
        .select("id, movement_type, occurred_at, reversed_batch_id")
        .in("movement_type", [query.direction, "REVERSAL"])
        .gte("occurred_at", saoPauloMonthStartIso(firstMonth))
        .order("occurred_at", { ascending: true })
        .order("id", { ascending: true })
        .range(from, to),
    ),
  ]);
  if (batchesResult.error) throw new AssistantAgentDataError("Não foi possível ler as movimentações.");

  const batches = (batchesResult.data ?? []) as BatchRow[];
  const batchIds = batches.filter((batch) => batch.movement_type === query.direction).map((batch) => batch.id);
  const lineTable = query.direction === "OUTBOUND" ? "outbound_batch_lines" : "inbound_batch_lines";
  const lineResults = await Promise.all(chunks(batchIds).flatMap((ids) => [
    fetchAllStatisticsRows<BatchLineRow>((from, to) =>
      supabase.from(lineTable)
        .select("id, batch_id, item_id, commercial_configuration_code_id, quantity")
        .in("batch_id", ids).order("id", { ascending: true }).range(from, to)),
    fetchAllStatisticsRows<BundleLineRow>((from, to) =>
      supabase.from("bundle_batch_lines")
        .select("id, batch_id, bundle_id, quantity")
        .in("batch_id", ids).order("id", { ascending: true }).range(from, to)),
  ]));
  if (lineResults.some((result) => result.error)) {
    throw new AssistantAgentDataError("Não foi possível ler as linhas das movimentações.");
  }

  const configurationByCodeId = new Map(snapshot.commercialCodes.map((code) => [code.id, code.configuration_id]));
  const lines: AgentMovementLine[] = [];
  for (const row of lineResults.flatMap((result) => (result.data ?? []) as Array<BatchLineRow | BundleLineRow>)) {
    if ("bundle_id" in row) {
      lines.push({ batchId: row.batch_id, target: { kind: "BUNDLE", id: row.bundle_id }, quantity: row.quantity });
    } else if (row.item_id) {
      lines.push({ batchId: row.batch_id, target: { kind: "ITEM", id: row.item_id }, quantity: row.quantity });
    } else if (row.commercial_configuration_code_id) {
      const configurationId = configurationByCodeId.get(row.commercial_configuration_code_id);
      if (configurationId) lines.push({ batchId: row.batch_id, target: { kind: "CONFIGURATION", id: configurationId }, quantity: row.quantity });
    }
  }

  return aggregateMonthlyMovement({
    direction: query.direction,
    months: query.months,
    now,
    batches: batches.map((batch) => ({
      id: batch.id,
      movementType: batch.movement_type,
      occurredAt: batch.occurred_at,
      reversedBatchId: batch.reversed_batch_id,
    })),
    lines,
    targets: buildAgentMonthlyTargets(inventory),
    texto: query.texto,
    limite: query.limite,
  });
}

// ---------------------------------------------------------------------------
// Histórico de movimentações
// ---------------------------------------------------------------------------

const dateTimeFormatter = new Intl.DateTimeFormat("pt-BR", {
  timeZone: saoPauloTimeZone,
  dateStyle: "short",
  timeStyle: "short",
});

export async function consultAgentHistory(query: {
  tipo: MovementType | "TODOS";
  dataInicial: string | null;
  dataFinal: string | null;
  usuario: string | null;
  busca: string | null;
  pagina: number;
}) {
  const filters = parseHistoryFilters({
    tipo: query.tipo === "TODOS" ? "ALL" : query.tipo,
    dataInicial: query.dataInicial ?? undefined,
    dataFinal: query.dataFinal ?? undefined,
    usuario: query.usuario ?? undefined,
    busca: query.busca ?? undefined,
    pagina: String(query.pagina),
  });
  const result = await loadHistoryList(filters);
  if (!result.data) throw new AssistantAgentDataError(result.error);
  return {
    pagina: result.data.pagination.currentPage,
    total_paginas: result.data.pagination.totalPages,
    total_operacoes: result.data.pagination.totalResults,
    operacoes: result.data.batches.map((batch) => ({
      quando: dateTimeFormatter.format(new Date(batch.occurredAt)),
      tipo: movementTypeLabels[batch.movementType],
      origem: movementSourceLabels[batch.source],
      usuario: batch.userName ?? "Nome não cadastrado",
      observacao: batch.description,
      revertida_ou_reversao: Boolean(batch.reversedBatchId),
      resumo: batch.summary,
      itens: batch.lines.map((line) => `${line.code} (${line.description}): ${line.quantity}`),
    })),
  };
}

// ---------------------------------------------------------------------------
// Consulta livre (somente leitura) nas views do schema assistant_read
// ---------------------------------------------------------------------------

export const agentFreeQueryMaxLength = 6_000;

// The database function is the real guard (STABLE, invoker RLS, allow-list of
// views, row limit). This only rejects obviously invalid input early.
export function prevalidateAgentFreeQuery(sql: string) {
  const trimmed = sql.trim().replace(/;\s*$/, "");
  if (!trimmed || trimmed.length > agentFreeQueryMaxLength) return null;
  if (!/^(select|with)\s/i.test(trimmed)) return null;
  return trimmed;
}

export async function consultAgentFreeQuery(sql: string) {
  const query = prevalidateAgentFreeQuery(sql);
  if (!query) {
    return { erro: "Use uma única consulta SELECT ou WITH sobre as views do assistant_read." };
  }
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("assistant_read_query", { p_sql: query });
  if (error) {
    if (error.code === "42501") throw new AssistantAgentDataError("Seu perfil não pode consultar os dados.");
    if (error.code === "PGRST202") throw new AssistantAgentDataError("A consulta livre ainda não está disponível no banco.");
    // SQL mistakes go back to the model so it can fix its own query.
    return { erro: (error.message ?? "Consulta inválida.").replace(uuidPattern, "[id]").slice(0, 500) };
  }
  return data;
}

// ---------------------------------------------------------------------------
// Pedidos de fornecedor (somente leitura)
// ---------------------------------------------------------------------------

export async function consultAgentSupplierOrders(query: {
  situacao: "ATIVOS" | "HISTORICO" | "TODOS";
  negociacao: string | null;
  codigo: string | null;
  aguardandoRetirada: boolean | null;
  aguardandoEntrada: boolean | null;
}) {
  const orderQuery: SupplierOrderAssistantQuery = {
    mode: query.negociacao ? "DETAIL" : "LIST",
    view: query.situacao === "ATIVOS" ? "active" : query.situacao === "HISTORICO" ? "history" : "all",
    negotiationNumber: query.negociacao,
    supplierOrderId: null,
    dateFrom: null,
    dateTo: null,
    dateField: "order_date",
    statuses: [],
    closureKinds: [],
    hasWaitingPickup: query.aguardandoRetirada,
    hasWaitingStock: query.aguardandoEntrada,
    fullyStockedAfterPickup: null,
    catalogCode: query.codigo,
    sort: "ORDER_DATE_DESC",
    aggregateMetric: null,
    lineFocus: "ALL",
    resultLimit: 10,
    description: "Consulta da Assistente",
  };
  const result = await consultAssistantSupplierOrders(orderQuery);
  // Internal ids and links stay in the backend; the model only sees business data.
  const { fallbackText, ...block } = result.block as { fallbackText: string } & Record<string, unknown>;
  return {
    resumo: fallbackText,
    dados: JSON.parse(JSON.stringify(block, (key, value) =>
      key === "href" || key === "id" || key.endsWith("Id") || key.endsWith("Href") ? undefined : value)
      .replace(uuidPattern, "[id]")),
  };
}
