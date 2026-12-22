import { splitServoModelAndCode } from "@/lib/ai/manual-stock-list-routing.mjs";
import type { AssistantStockEntryTarget } from "@/lib/assistant-types";
import {
  loadManualStockEntryTargetsByIds,
  resolveManualStockEntryTargets,
} from "@/lib/assistant-stock-entry-data";
import type { StockFlowBundleCode } from "@/lib/inbound-types";
import { loadStockFlowBundleCodes } from "@/lib/stock-flow-bundles";
import type { createClient } from "@/lib/supabase/server";

// Targets of manual entries and exits: items, complete boxes and ready kits.
// Only these two flows accept ready kits; assembly and minimum stock keep using
// the item/box loader directly.
type SupabaseClient = Awaited<ReturnType<typeof createClient>>;
export type StockFlowTargetKind = AssistantStockEntryTarget["kind"];
type CatalogTarget = AssistantStockEntryTarget & { kind: "ITEM" | "COMMERCIAL_CODE" };
export type BundleMovement = {
  quantity_change: number; quantity_before: number; quantity_after: number; created_at: string;
};

export function isCatalogTarget<T extends AssistantStockEntryTarget>(
  target: T,
): target is T & { kind: CatalogTarget["kind"] } {
  return target.kind !== "BUNDLE_CODE";
}

export function stockFlowIdentityKey(target: AssistantStockEntryTarget) {
  if (target.kind === "COMMERCIAL_CODE") return `CONFIG:${target.configurationId ?? target.targetId}`;
  return `${target.kind === "ITEM" ? "ITEM" : "BUNDLE"}:${target.targetId}`;
}

export function toStockFlowRpcLine(line: { kind: StockFlowTargetKind; targetId: string; quantity: number }) {
  if (line.kind === "ITEM") return { kind: line.kind, item_id: line.targetId, quantity: line.quantity };
  if (line.kind === "BUNDLE_CODE") return { kind: line.kind, bundle_code_id: line.targetId, quantity: line.quantity };
  return { kind: line.kind, commercial_code_id: line.targetId, quantity: line.quantity };
}

function compactCode(value: string) {
  return value.normalize("NFD").replace(/[̀-ͯ]/g, "").toLocaleUpperCase("pt-BR").replace(/[^A-Z0-9]/g, "");
}

// One representative code per ready kit, so aliases never split its balance.
function toTarget(code: StockFlowBundleCode, codes: StockFlowBundleCode[]): AssistantStockEntryTarget {
  const main = codes.find((candidate) => candidate.bundleId === code.bundleId) ?? code;
  return { kind: "BUNDLE_CODE", targetId: main.bundleCodeId, configurationId: null, displayCode: code.code,
    aliases: code.aliases, typeLabel: "Kit pronto", description: code.description, detail: null,
    currentStock: code.readyBalance };
}

export function findBundleByCode(codes: StockFlowBundleCode[], query: string) {
  const wanted = compactCode(query.replace(/^\s*c[oó]d(?:igo)?\.?\s*/iu, "").replace(/^\s*(?:kit|conjunto)\s+pronto\s+/iu, ""));
  const code = wanted ? codes.find((candidate) => compactCode(candidate.code) === wanted) : undefined;
  return code ? toTarget(code, codes) : null;
}

const completeSuffix = /^(.+?)\s+complet([oa])$/iu;

export async function resolveStockFlowTargets(
  supabase: SupabaseClient,
  query: string,
  requestedIdentity: "ITEM" | "COMMERCIAL_CODE" | null,
): Promise<{ targets: AssistantStockEntryTarget[]; failed: boolean }> {
  const modelAndCode = splitServoModelAndCode(query);
  if (modelAndCode) {
    const box = await resolveManualStockEntryTargets(supabase, modelAndCode.code, "COMMERCIAL_CODE");
    if (box.failed) return box;
    // The model must be the box's servo: "MBF-015 9A" matches nothing.
    const compact = (value: string) => value.toUpperCase().replace(/[^A-Z0-9]/g, "");
    return { targets: box.targets.filter((target) => compact(target.description).includes(modelAndCode.model)), failed: false };
  }
  const resolved = await resolveManualStockEntryTargets(supabase, query, requestedIdentity);
  if (resolved.failed || resolved.targets.length) return resolved;

  let bundleCodes: StockFlowBundleCode[];
  try {
    bundleCodes = await loadStockFlowBundleCodes(supabase);
  } catch {
    return { targets: [], failed: true };
  }
  const bundle = findBundleByCode(bundleCodes, query);
  if (bundle) return { targets: [bundle], failed: false };

  // "1H completo" is the ready kit whose recipe contains box 1H (1HC). Without
  // such a kit, or for "1H completa", it is the complete box itself.
  const complete = query.trim().match(completeSuffix);
  if (!complete) return resolved;
  const box = await resolveManualStockEntryTargets(supabase, complete[1].replace(/\s+/g, ""), "COMMERCIAL_CODE");
  if (box.failed || box.targets.length !== 1 || complete[2].toLowerCase() === "a") return box;
  const components = await supabase.from("commercial_bundle_components")
    .select("bundle_id").eq("configuration_id", box.targets[0].configurationId!);
  if (components.error) return { targets: [], failed: true };
  const bundleIds = new Set((components.data ?? []).map((row) => row.bundle_id as string));
  const kits = Array.from(bundleIds).flatMap((bundleId) => bundleCodes.find((code) => code.bundleId === bundleId) ?? []);
  if (kits.length === 0) return box;
  // Two kits share this box: never guess which one.
  return { targets: kits.length === 1 ? [toTarget(kits[0], bundleCodes)] : [], failed: false };
}

export async function loadStockFlowTargetsByIds(
  supabase: SupabaseClient,
  lines: Array<{ kind: StockFlowTargetKind; targetId: string }>,
) {
  const catalogLines = lines.flatMap((line) => line.kind === "BUNDLE_CODE" ? [] : [{ kind: line.kind, targetId: line.targetId }]);
  const bundleLines = lines.filter((line) => line.kind === "BUNDLE_CODE");
  const targets = new Map<string, AssistantStockEntryTarget>();
  if (catalogLines.length) {
    const loaded = await loadManualStockEntryTargetsByIds(supabase, catalogLines);
    if (loaded.failed) return { targets, failed: true };
    loaded.targets.forEach((target, key) => targets.set(key, target));
  }
  if (bundleLines.length) {
    try {
      const codes = await loadStockFlowBundleCodes(supabase);
      for (const line of bundleLines) {
        const code = codes.find((candidate) => candidate.bundleCodeId === line.targetId);
        if (code) targets.set(`BUNDLE_CODE:${line.targetId}`, { ...toTarget(code, codes), targetId: line.targetId });
      }
    } catch {
      return { targets, failed: true };
    }
  }
  return { targets, failed: targets.size !== lines.length };
}

// Movements of the confirmed batch, keyed by the ready kit code in the request.
export async function loadBundleMovements(
  supabase: SupabaseClient,
  batchId: string,
  lines: Array<{ kind: StockFlowTargetKind; targetId: string }>,
): Promise<Map<string, BundleMovement> | null> {
  const result = new Map<string, BundleMovement>();
  if (!lines.some((line) => line.kind === "BUNDLE_CODE")) return result;
  const [batchLines, movements] = await Promise.all([
    supabase.from("bundle_batch_lines").select("bundle_code_id, bundle_id").eq("batch_id", batchId),
    supabase.from("bundle_stock_movements")
      .select("bundle_id, quantity_change, quantity_before, quantity_after, created_at").eq("batch_id", batchId),
  ]);
  if (batchLines.error || movements.error) return null;
  const byBundle = new Map((movements.data ?? []).map((row) => [row.bundle_id as string, row as unknown as BundleMovement]));
  for (const line of batchLines.data ?? []) {
    const movement = byBundle.get(line.bundle_id as string);
    if (movement) result.set(line.bundle_code_id as string, movement);
  }
  return result;
}
