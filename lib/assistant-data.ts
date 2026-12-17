import "server-only";
import { loadAssistantBundles } from "@/lib/assistant-bundles";

import { customerFacingInventoryLabels } from "@/lib/customer-facing-inventory-labels";
import {
  matchesCatalogDescription,
  matchesServoModel,
  normalizeCatalogSearchText,
  normalizeServoModel,
} from "@/lib/servo-model-search";
import {
  assistantQueryMaxLength,
  type AssistantCatalogMediaBlock,
  type AssistantCatalogMediaTarget,
  type AssistantCommercialConfigurationResult,
  type AssistantCommercialBundleResult,
  type AssistantInventoryAlertCard,
  type AssistantInventoryAlertsBlock,
  type AssistantInventoryItemSummaryBlock,
  type AssistantInventoryItemSummaryMetric,
  type AssistantInventoryItemSummaryTarget,
  type AssistantInventoryMultiItemEntry,
  type AssistantInventoryMultiItemSummaryBlock,
  type AssistantItemLookupResult,
  type AssistantMediaDescriptor,
  type AssistantPhysicalItemResult,
  type AssistantServoModelInventoryBreakdownBlock,
  type AssistantStockAttentionItem,
  type AssistantStockSummaryResult,
} from "@/lib/assistant-types";
import { createCommercialImageUrlMap } from "@/lib/commercial-configuration-images";
import {
  createCompatibleKitImageMap,
  type CompatibleKitImageOption,
} from "@/lib/compatible-kit-images";
import { loadHomeData } from "@/lib/home-data";
import {
  calculatePhysicalStockByItem,
  getConfigurationStockState,
  type PhysicalStockItemType,
} from "@/lib/stock-calculations";
import { createClient } from "@/lib/supabase/server";
import {
  fetchAllSupabaseRows,
  fetchAllSupabaseRowsByChunks,
} from "@/lib/supabase-read-pagination";

type ItemRow = {
  id: string;
  code: string;
  description: string;
  item_type: PhysicalStockItemType;
  minimum_stock: number;
  is_active: boolean;
};

type ServoModelRow = {
  item_id: string;
  model: string | null;
};

type StockBalanceRow = {
  item_id: string;
  quantity: number;
};

type CommercialConfigurationRow = {
  id: string;
  description: string | null;
  servo_id: string;
  installation_kit_id: string;
  minimum_stock: number;
  is_active: boolean;
  image_path: string | null;
};

type CommercialConfigurationCodeRow = {
  id: string;
  configuration_id: string;
  code: string;
  is_active: boolean;
};

type ConfigurationBalanceRow = {
  configuration_id: string;
  quantity: number;
};

type RepairCompatibilityRow = {
  servo_id: string;
  repair_kit_id: string;
};

type AssistantStockSnapshot = {
  bundles?: AssistantCommercialBundleResult[];
  items: ItemRow[];
  servoModels: ServoModelRow[];
  stockBalances: StockBalanceRow[];
  configurations: CommercialConfigurationRow[];
  configurationCodes: CommercialConfigurationCodeRow[];
  configurationBalances: ConfigurationBalanceRow[];
  repairCompatibilities: RepairCompatibilityRow[];
};

export class AssistantDataError extends Error {
  constructor() {
    super("Assistant stock data is unavailable.");
    this.name = "AssistantDataError";
  }
}

function normalizeSearch(value: string) {
  return normalizeCatalogSearchText(value);
}

function compareCodes(first: string, second: string) {
  return first.localeCompare(second, "pt-BR", {
    numeric: true,
    sensitivity: "base",
  });
}

function getLookupResultCode(
  result: AssistantItemLookupResult["results"][number],
) {
  return result.kind === "COMMERCIAL_CONFIGURATION"
    ? result.matched_commercial_code
    : result.code;
}

async function loadAssistantStockSnapshot(): Promise<AssistantStockSnapshot> {
  const supabase = await createClient();
  const [
    itemsResult,
    servoModelsResult,
    stockBalancesResult,
    configurationsResult,
    configurationCodesResult,
    configurationBalancesResult,
    repairCompatibilitiesResult,
  ] = await Promise.all([
    fetchAllSupabaseRows<ItemRow>(
      (from, to) => supabase.from("items").select("id, code, description, item_type, minimum_stock, is_active").order("id").range(from, to),
      (row) => row.id,
    ),
    fetchAllSupabaseRows<ServoModelRow>(
      (from, to) => supabase.from("servo_models").select("item_id, model").order("item_id").range(from, to),
      (row) => row.item_id,
    ),
    fetchAllSupabaseRows<StockBalanceRow>(
      (from, to) => supabase.from("stock_balances").select("item_id, quantity").order("item_id").range(from, to),
      (row) => row.item_id,
    ),
    fetchAllSupabaseRows<CommercialConfigurationRow>(
      (from, to) => supabase.from("commercial_configurations").select("id, description, servo_id, installation_kit_id, minimum_stock, is_active, image_path").order("id").range(from, to),
      (row) => row.id,
    ),
    fetchAllSupabaseRows<CommercialConfigurationCodeRow>(
      (from, to) => supabase.from("commercial_configuration_codes").select("id, configuration_id, code, is_active").order("id").range(from, to),
      (row) => row.id,
    ),
    fetchAllSupabaseRows<ConfigurationBalanceRow>(
      (from, to) => supabase.from("configuration_stock_balances").select("configuration_id, quantity").order("configuration_id").range(from, to),
      (row) => row.configuration_id,
    ),
    fetchAllSupabaseRows<RepairCompatibilityRow>(
      (from, to) => supabase.from("servo_repair_compatibility").select("servo_id, repair_kit_id").order("servo_id").order("repair_kit_id").range(from, to),
      (row) => `${row.servo_id}:${row.repair_kit_id}`,
    ),
  ]);

  const readError = [
    itemsResult.error,
    servoModelsResult.error,
    stockBalancesResult.error,
    configurationsResult.error,
    configurationCodesResult.error,
    configurationBalancesResult.error,
    repairCompatibilitiesResult.error,
  ].find(Boolean);

  if (readError) {
    throw new AssistantDataError();
  }

  const snapshot: AssistantStockSnapshot = {
    items: (itemsResult.data ?? []) as ItemRow[],
    servoModels: (servoModelsResult.data ?? []) as ServoModelRow[],
    stockBalances: (stockBalancesResult.data ?? []) as StockBalanceRow[],
    configurations: (configurationsResult.data ??
      []) as CommercialConfigurationRow[],
    configurationCodes: (configurationCodesResult.data ??
      []) as CommercialConfigurationCodeRow[],
    configurationBalances: (configurationBalancesResult.data ??
      []) as ConfigurationBalanceRow[],
    repairCompatibilities: (repairCompatibilitiesResult.data ??
      []) as RepairCompatibilityRow[],
  };
  try {
    snapshot.bundles = await loadAssistantBundles(supabase, undefined, {
      catalog: {
        items: snapshot.items,
        servoModels: snapshot.servoModels,
        configurations: snapshot.configurations,
        commercialCodes: snapshot.configurationCodes,
      },
      itemBalances: new Map(
        snapshot.stockBalances.map((row) => [row.item_id, row.quantity]),
      ),
      configurationBalances: new Map(
        snapshot.configurationBalances.map((row) => [row.configuration_id, row.quantity]),
      ),
    });
  } catch {
    throw new AssistantDataError();
  }
  return snapshot;
}

function buildLookupCatalog(snapshot: AssistantStockSnapshot) {
  const activeItems = snapshot.items.filter((item) => item.is_active);
  const activeItemById = new Map(activeItems.map((item) => [item.id, item]));
  const modelByItemId = new Map(
    snapshot.servoModels.map((servo) => [
      servo.item_id,
      servo.model?.trim() || null,
    ]),
  );
  const looseQuantityByItemId = new Map(
    snapshot.stockBalances.map((balance) => [
      balance.item_id,
      balance.quantity,
    ]),
  );
  const assembledQuantityByConfigurationId = new Map(
    snapshot.configurationBalances.map((balance) => [
      balance.configuration_id,
      balance.quantity,
    ]),
  );
  const physicalStockByItemId = calculatePhysicalStockByItem(
    activeItems.map((item) => ({
      id: item.id,
      itemType: item.item_type,
    })),
    snapshot.stockBalances.map((balance) => ({
      itemId: balance.item_id,
      quantity: balance.quantity,
    })),
    snapshot.configurations.map((configuration) => ({
      id: configuration.id,
      servoId: configuration.servo_id,
      installationKitId: configuration.installation_kit_id,
    })),
    snapshot.configurationBalances.map((balance) => ({
      configurationId: balance.configuration_id,
      quantity: balance.quantity,
    })),
  );
  const activeAliasesByConfigurationId = new Map<string, string[]>();

  snapshot.configurationCodes
    .filter((code) => code.is_active)
    .forEach((code) => {
      const aliases =
        activeAliasesByConfigurationId.get(code.configuration_id) ?? [];
      aliases.push(code.code);
      activeAliasesByConfigurationId.set(code.configuration_id, aliases);
    });

  activeAliasesByConfigurationId.forEach((aliases) =>
    aliases.sort(compareCodes),
  );

  const physicalItems: AssistantPhysicalItemResult[] = activeItems.map(
    (item) => {
      const quantities = physicalStockByItemId.get(item.id) ?? {
        looseQuantity: 0,
        mountedQuantity: 0,
        totalQuantity: 0,
      };
      const base = {
        kind: item.item_type,
        item_id: item.id,
        code: item.code,
        description: item.description,
        minimum_stock: item.minimum_stock,
        loose_quantity: quantities.looseQuantity,
      } as const;

      if (item.item_type === "SERVO") {
        return {
          ...base,
          model: modelByItemId.get(item.id) ?? null,
          mounted_quantity: quantities.mountedQuantity,
          total_quantity: quantities.totalQuantity,
        };
      }

      if (item.item_type === "INSTALLATION_KIT") {
        return {
          ...base,
          mounted_quantity: quantities.mountedQuantity,
          total_quantity: quantities.totalQuantity,
        };
      }

      if (item.item_type === "REPAIR_KIT") {
        const compatibleServos = snapshot.repairCompatibilities
          .filter((compatibility) => compatibility.repair_kit_id === item.id)
          .flatMap((compatibility) => {
            const servo = activeItemById.get(compatibility.servo_id);

            if (servo?.item_type !== "SERVO") {
              return [];
            }

            return [
              {
                code: servo.code,
                description: servo.description,
                model: modelByItemId.get(servo.id) ?? null,
              },
            ];
          })
          .sort((first, second) => compareCodes(first.code, second.code));

        return {
          ...base,
          compatible_servos: compatibleServos,
        };
      }

      return base;
    },
  );

  const configurations: AssistantCommercialConfigurationResult[] =
    snapshot.configurations.flatMap((configuration) => {
      const servo = activeItemById.get(configuration.servo_id);
      const installationKit = activeItemById.get(
        configuration.installation_kit_id,
      );
      const aliases =
        activeAliasesByConfigurationId.get(configuration.id) ?? [];

      if (
        !configuration.is_active ||
        servo?.item_type !== "SERVO" ||
        installationKit?.item_type !== "INSTALLATION_KIT" ||
        aliases.length === 0
      ) {
        return [];
      }

      const servoLooseQuantity = looseQuantityByItemId.get(servo.id) ?? 0;
      const kitLooseQuantity =
        looseQuantityByItemId.get(installationKit.id) ?? 0;

      return [
        {
          kind: "COMMERCIAL_CONFIGURATION" as const,
          configuration_id: configuration.id,
          matched_commercial_code: aliases[0],
          aliases,
          description:
            configuration.description?.trim() ||
            `${servo.description} + ${installationKit.code}`,
          servo: {
            code: servo.code,
            description: servo.description,
            model: modelByItemId.get(servo.id) ?? null,
            loose_quantity: servoLooseQuantity,
          },
          installation_kit: {
            code: installationKit.code,
            description: installationKit.description,
            loose_quantity: kitLooseQuantity,
          },
          assembled_quantity:
            assembledQuantityByConfigurationId.get(configuration.id) ?? 0,
          maximum_assemblable: Math.min(
            servoLooseQuantity,
            kitLooseQuantity,
          ),
          minimum_stock: configuration.minimum_stock,
        },
      ];
    });

  return {
    activeItems,
    physicalItems,
    configurations,
    bundles: snapshot.bundles ?? [],
    modelByItemId,
    physicalStockByItemId,
    activeAliasesByConfigurationId,
    assembledQuantityByConfigurationId,
  };
}

const physicalItemTypeLabels: Record<PhysicalStockItemType, string> = {
  SERVO: customerFacingInventoryLabels.looseServo,
  INSTALLATION_KIT: "Kit de instalação",
  REPAIR_KIT: "Jogo de reparo",
  LOOSE_PART: "Peça avulsa",
};

type AssistantMediaMaps = {
  configurationImageById: Map<
    string,
    Extract<
      AssistantMediaDescriptor,
      { kind: "commercial_configuration_image" }
    >
  >;
  compatibleKitImagesByItemId: Map<string, CompatibleKitImageOption[]>;
};

async function buildAssistantMediaMaps(
  snapshot: AssistantStockSnapshot,
  requestedConfigurationIds: Set<string>,
  requestedInstallationKitIds: Set<string>,
): Promise<AssistantMediaMaps> {
  if (
    requestedConfigurationIds.size === 0 &&
    requestedInstallationKitIds.size === 0
  ) {
    return {
      configurationImageById: new Map(),
      compatibleKitImagesByItemId: new Map(),
    };
  }

  const activeItemById = new Map(
    snapshot.items
      .filter((item) => item.is_active)
      .map((item) => [item.id, item]),
  );
  const modelByItemId = new Map(
    snapshot.servoModels.map((servo) => [
      servo.item_id,
      servo.model?.trim() || null,
    ]),
  );
  const activeAliasesByConfigurationId = new Map<string, string[]>();

  snapshot.configurationCodes
    .filter((code) => code.is_active)
    .forEach((code) => {
      const aliases =
        activeAliasesByConfigurationId.get(code.configuration_id) ?? [];
      aliases.push(code.code);
      activeAliasesByConfigurationId.set(code.configuration_id, aliases);
    });
  activeAliasesByConfigurationId.forEach((aliases) =>
    aliases.sort(compareCodes),
  );

  const relevantConfigurations = snapshot.configurations.filter(
    (configuration) => {
      const servo = activeItemById.get(configuration.servo_id);
      const installationKit = activeItemById.get(
        configuration.installation_kit_id,
      );

      return (
        Boolean(configuration.image_path) &&
        configuration.is_active &&
        servo?.item_type === "SERVO" &&
        installationKit?.item_type === "INSTALLATION_KIT" &&
        (activeAliasesByConfigurationId.get(configuration.id)?.length ?? 0) >
          0 &&
        (requestedConfigurationIds.has(configuration.id) ||
          requestedInstallationKitIds.has(configuration.installation_kit_id))
      );
    },
  );
  if (relevantConfigurations.length === 0) {
    return {
      configurationImageById: new Map(),
      compatibleKitImagesByItemId: new Map(),
    };
  }

  const supabase = await createClient();
  const imageUrlByPath = await createCommercialImageUrlMap(
    supabase,
    relevantConfigurations.map((configuration) => configuration.image_path),
  );
  const configurationImageById: AssistantMediaMaps["configurationImageById"] =
    new Map();
  const compatibleKitImagesByItemId = createCompatibleKitImageMap(
    relevantConfigurations.flatMap((configuration) => {
      const imageUrl = configuration.image_path
        ? (imageUrlByPath.get(configuration.image_path) ?? null)
        : null;
      const servo = activeItemById.get(configuration.servo_id);
      const installationKit = activeItemById.get(
        configuration.installation_kit_id,
      );
      const commercialCodes =
        activeAliasesByConfigurationId.get(configuration.id) ?? [];

      if (
        !imageUrl ||
        servo?.item_type !== "SERVO" ||
        installationKit?.item_type !== "INSTALLATION_KIT"
      ) {
        return [];
      }

      configurationImageById.set(configuration.id, {
        kind: "commercial_configuration_image",
        commercialCodes,
        imageUrl,
      });

      return [
        {
          installationKitId: installationKit.id,
          configurationId: configuration.id,
          commercialCodes,
          servoCode: servo.code,
          servoDescription: servo.description,
          servoModel: modelByItemId.get(servo.id) ?? null,
          installationKitCode: installationKit.code,
          description:
            configuration.description?.trim() ||
            `${servo.description} + ${installationKit.code}`,
          imageUrl,
        },
      ];
    }),
  );

  return {
    configurationImageById,
    compatibleKitImagesByItemId,
  };
}

function buildInventoryTargetHref(
  targetKind: "item" | "commercial_configuration",
  targetId: string,
  includeAttentionFilter = false,
) {
  const targetParam =
    targetKind === "item" ? "item" : "configuration";
  const params = new URLSearchParams();

  if (includeAttentionFilter) {
    params.set("status", "attention");
  }

  params.set(targetParam, targetId);
  return `/estoque?${params.toString()}`;
}

function getAttentionFallbackText(
  items: AssistantStockAttentionItem[],
  zeroCount: number,
  lowCount: number,
  remainingCount: number,
) {
  if (zeroCount + lowCount === 0) {
    return "Estoque em dia. Nenhum item precisa de reposição no momento.";
  }

  const itemLines = items.map(
    (item) =>
      `Código ${item.code}, ${item.description}, estoque ${item.current_quantity}, mínimo ${item.minimum_stock}, ${item.status === "ZERO" ? "zerado" : "baixo"}.`,
  );
  const remainingLine =
    remainingCount > 0
      ? `${remainingCount} ${
          remainingCount === 1
            ? "item adicional precisa"
            : "itens adicionais precisam"
        } de atenção.`
      : null;

  return [
    "Itens para repor.",
    `${zeroCount} ${zeroCount === 1 ? "item zerado" : "itens zerados"} e ${lowCount} ${lowCount === 1 ? "item baixo" : "itens baixos"}.`,
    ...itemLines,
    ...(remainingLine ? [remainingLine] : []),
  ].join("\n");
}

export async function consultAssistantItem(
  rawQuery: string,
): Promise<AssistantItemLookupResult> {
  const query = rawQuery.trim();

  if (!query || query.length > assistantQueryMaxLength) {
    throw new AssistantDataError();
  }

  const normalizedQuery = normalizeSearch(query);
  const snapshot = await loadAssistantStockSnapshot();
  const { physicalItems, configurations, bundles } = buildLookupCatalog(snapshot);
  const exactPhysicalItems = physicalItems.filter(
    (item) => normalizeSearch(item.code) === normalizedQuery,
  );
  const exactConfigurations = configurations
    .filter((configuration) =>
      configuration.aliases.some(
        (alias) => normalizeSearch(alias) === normalizedQuery,
      ),
    )
    .map((configuration) => ({
      ...configuration,
      matched_commercial_code:
        configuration.aliases.find(
          (alias) => normalizeSearch(alias) === normalizedQuery,
        ) ?? configuration.aliases[0],
    }));
  const exactBundles = bundles
    .filter((bundle) => bundle.aliases.some((code) => normalizeSearch(code) === normalizedQuery))
    .map((bundle) => ({
      ...bundle,
      code: bundle.aliases.find((code) => normalizeSearch(code) === normalizedQuery) ?? bundle.code,
    }));
  const exactResults = [...exactPhysicalItems, ...exactConfigurations, ...exactBundles];

  if (exactResults.length > 0) {
    return {
      query,
      exact_code_match: true,
      results: exactResults,
    };
  }

  const hasExactServoModelMatch =
    physicalItems.some(
      (item) =>
        item.kind === "SERVO" && matchesServoModel(query, item.model),
    ) ||
    configurations.some((configuration) =>
      matchesServoModel(query, configuration.servo.model),
    );
  const matchingPhysicalItems = physicalItems.filter((item) =>
    normalizeSearch(item.code) === normalizedQuery ||
    (item.kind === "SERVO" && matchesServoModel(query, item.model)) ||
    (!hasExactServoModelMatch &&
      matchesCatalogDescription(query, item.description)),
  );
  const matchingConfigurations = configurations
    .filter((configuration) =>
      configuration.aliases.some(
        (alias) => normalizeSearch(alias) === normalizedQuery,
      ) ||
      matchesServoModel(query, configuration.servo.model) ||
      (!hasExactServoModelMatch &&
        (matchesCatalogDescription(query, configuration.description) ||
          matchesCatalogDescription(
            query,
            configuration.servo.description,
          ) ||
          matchesCatalogDescription(
            query,
            configuration.installation_kit.description,
          ))),
    )
    .map((configuration) => ({
      ...configuration,
      matched_commercial_code:
        configuration.aliases.find((alias) =>
          normalizeSearch(alias).includes(normalizedQuery),
        ) ?? configuration.aliases[0],
    }));

  return {
    query,
    exact_code_match: false,
    results: [...matchingPhysicalItems, ...matchingConfigurations, ...bundles.filter((bundle) => !hasExactServoModelMatch && matchesCatalogDescription(query, bundle.description))]
      .sort((first, second) =>
        compareCodes(getLookupResultCode(first), getLookupResultCode(second)),
      )
      .slice(0, 12),
  };
}

async function loadAssistantCatalogMediaSnapshot(
  queryCode: string,
): Promise<AssistantStockSnapshot> {
  const supabase = await createClient();
  const [itemsResult, exactCodesResult] = await Promise.all([
    supabase
      .from("items")
      .select("id, code, description, item_type, minimum_stock, is_active")
      .eq("code", queryCode)
      .eq("is_active", true)
      .limit(2),
    supabase
      .from("commercial_configuration_codes")
      .select("id, configuration_id, code, is_active")
      .eq("code", queryCode)
      .eq("is_active", true)
      .limit(2),
  ]);

  if (itemsResult.error || exactCodesResult.error) {
    throw new AssistantDataError();
  }

  const exactItems = (itemsResult.data ?? []) as ItemRow[];
  const exactCodes = (exactCodesResult.data ??
    []) as CommercialConfigurationCodeRow[];
  const exactConfigurationIds = Array.from(
    new Set(exactCodes.map((code) => code.configuration_id)),
  );
  const installationKitIds = exactItems
    .filter((item) => item.item_type === "INSTALLATION_KIT")
    .map((item) => item.id);
  const configurationSelect =
    "id, description, servo_id, installation_kit_id, minimum_stock, is_active, image_path";
  const exactConfigurationsPromise =
    exactConfigurationIds.length > 0
      ? supabase
          .from("commercial_configurations")
          .select(configurationSelect)
          .in("id", exactConfigurationIds)
      : Promise.resolve({ data: [], error: null });
  const compatibleConfigurationsPromise = fetchAllSupabaseRowsByChunks<
    string,
    CommercialConfigurationRow
  >(
    installationKitIds,
    (ids, from, to) => supabase
      .from("commercial_configurations")
      .select(configurationSelect)
      .in("installation_kit_id", ids)
      .eq("is_active", true)
      .order("id")
      .range(from, to),
    (row) => row.id,
  );
  const [exactConfigurationsResult, compatibleConfigurationsResult] =
    await Promise.all([
      exactConfigurationsPromise,
      compatibleConfigurationsPromise,
    ]);

  if (
    exactConfigurationsResult.error ||
    compatibleConfigurationsResult.error
  ) {
    throw new AssistantDataError();
  }

  const configurationById = new Map<string, CommercialConfigurationRow>();
  [
    ...(exactConfigurationsResult.data ?? []),
    ...(compatibleConfigurationsResult.data ?? []),
  ].forEach((configuration) => {
    const row = configuration as CommercialConfigurationRow;
    configurationById.set(row.id, row);
  });
  const configurations = Array.from(configurationById.values());
  const configurationIds = configurations.map(
    (configuration) => configuration.id,
  );
  const componentItemIds = Array.from(
    new Set(
      configurations.flatMap((configuration) => [
        configuration.servo_id,
        configuration.installation_kit_id,
      ]),
    ),
  );
  const servoIds = Array.from(
    new Set(configurations.map((configuration) => configuration.servo_id)),
  );
  const componentItemsPromise = fetchAllSupabaseRowsByChunks<string, ItemRow>(
    componentItemIds,
    (ids, from, to) => supabase.from("items").select("id, code, description, item_type, minimum_stock, is_active").in("id", ids).order("id").range(from, to),
    (row) => row.id,
  );
  const aliasesPromise = fetchAllSupabaseRowsByChunks<
    string,
    CommercialConfigurationCodeRow
  >(
    configurationIds,
    (ids, from, to) => supabase.from("commercial_configuration_codes").select("id, configuration_id, code, is_active").in("configuration_id", ids).eq("is_active", true).order("id").range(from, to),
    (row) => row.id,
  );
  const servoModelsPromise = fetchAllSupabaseRowsByChunks<
    string,
    ServoModelRow
  >(
    servoIds,
    (ids, from, to) => supabase.from("servo_models").select("item_id, model").in("item_id", ids).order("item_id").range(from, to),
    (row) => row.item_id,
  );
  const [componentItemsResult, aliasesResult, servoModelsResult] =
    await Promise.all([
      componentItemsPromise,
      aliasesPromise,
      servoModelsPromise,
    ]);

  if (
    componentItemsResult.error ||
    aliasesResult.error ||
    servoModelsResult.error
  ) {
    throw new AssistantDataError();
  }

  const itemById = new Map<string, ItemRow>();
  [
    ...exactItems,
    ...((componentItemsResult.data ?? []) as ItemRow[]),
  ].forEach((item) => itemById.set(item.id, item));

  return {
    items: Array.from(itemById.values()),
    servoModels: (servoModelsResult.data ?? []) as ServoModelRow[],
    stockBalances: [],
    configurations,
    configurationCodes: (aliasesResult.data ??
      []) as CommercialConfigurationCodeRow[],
    configurationBalances: [],
    repairCompatibilities: [],
  };
}

async function loadAssistantExactItemSnapshot(
  queryCode: string,
): Promise<AssistantStockSnapshot> {
  const supabase = await createClient();
  const [itemsResult, exactCodesResult, bundles] = await Promise.all([
    supabase
      .from("items")
      .select("id, code, description, item_type, minimum_stock, is_active")
      .eq("code", queryCode)
      .eq("is_active", true)
      .limit(2),
    supabase
      .from("commercial_configuration_codes")
      .select("id, configuration_id, code, is_active")
      .eq("code", queryCode)
      .eq("is_active", true)
      .limit(2),
    loadAssistantBundles(supabase, [queryCode]).catch(() => {
      throw new AssistantDataError();
    }),
  ]);

  if (itemsResult.error || exactCodesResult.error) {
    throw new AssistantDataError();
  }

  const exactItems = (itemsResult.data ?? []) as ItemRow[];
  const exactCodes = (exactCodesResult.data ??
    []) as CommercialConfigurationCodeRow[];
  const exactConfigurationIds = Array.from(
    new Set(exactCodes.map((code) => code.configuration_id)),
  );
  const exactServoIds = exactItems
    .filter((item) => item.item_type === "SERVO")
    .map((item) => item.id);
  const exactInstallationKitIds = exactItems
    .filter((item) => item.item_type === "INSTALLATION_KIT")
    .map((item) => item.id);
  const configurationSelect =
    "id, description, servo_id, installation_kit_id, minimum_stock, is_active, image_path";
  const exactConfigurationsPromise =
    exactConfigurationIds.length > 0
      ? supabase
          .from("commercial_configurations")
          .select(configurationSelect)
          .in("id", exactConfigurationIds)
      : Promise.resolve({ data: [], error: null });
  const servoConfigurationsPromise = fetchAllSupabaseRowsByChunks<
    string,
    CommercialConfigurationRow
  >(
    exactServoIds,
    (ids, from, to) => supabase.from("commercial_configurations").select(configurationSelect).in("servo_id", ids).order("id").range(from, to),
    (row) => row.id,
  );
  const kitConfigurationsPromise = fetchAllSupabaseRowsByChunks<
    string,
    CommercialConfigurationRow
  >(
    exactInstallationKitIds,
    (ids, from, to) => supabase.from("commercial_configurations").select(configurationSelect).in("installation_kit_id", ids).order("id").range(from, to),
    (row) => row.id,
  );
  const [
    exactConfigurationsResult,
    servoConfigurationsResult,
    kitConfigurationsResult,
  ] = await Promise.all([
    exactConfigurationsPromise,
    servoConfigurationsPromise,
    kitConfigurationsPromise,
  ]);

  if (
    exactConfigurationsResult.error ||
    servoConfigurationsResult.error ||
    kitConfigurationsResult.error
  ) {
    throw new AssistantDataError();
  }

  const configurationById = new Map<string, CommercialConfigurationRow>();
  [
    ...(exactConfigurationsResult.data ?? []),
    ...(servoConfigurationsResult.data ?? []),
    ...(kitConfigurationsResult.data ?? []),
  ].forEach((configuration) => {
    const row = configuration as CommercialConfigurationRow;
    configurationById.set(row.id, row);
  });
  const configurations = Array.from(configurationById.values());
  const configurationIds = configurations.map(
    (configuration) => configuration.id,
  );
  const componentItemIds = Array.from(
    new Set(
      configurations.flatMap((configuration) => [
        configuration.servo_id,
        configuration.installation_kit_id,
      ]),
    ),
  );
  const relevantItemIds = Array.from(
    new Set([...exactItems.map((item) => item.id), ...componentItemIds]),
  );
  const servoModelIds = Array.from(
    new Set(configurations.map((configuration) => configuration.servo_id)),
  );
  const componentItemsPromise = fetchAllSupabaseRowsByChunks<string, ItemRow>(
    componentItemIds,
    (ids, from, to) => supabase.from("items").select("id, code, description, item_type, minimum_stock, is_active").in("id", ids).order("id").range(from, to),
    (row) => row.id,
  );
  const aliasesPromise = fetchAllSupabaseRowsByChunks<
    string,
    CommercialConfigurationCodeRow
  >(
    configurationIds,
    (ids, from, to) => supabase.from("commercial_configuration_codes").select("id, configuration_id, code, is_active").in("configuration_id", ids).eq("is_active", true).order("id").range(from, to),
    (row) => row.id,
  );
  const stockBalancesPromise = fetchAllSupabaseRowsByChunks<
    string,
    StockBalanceRow
  >(
    relevantItemIds,
    (ids, from, to) => supabase.from("stock_balances").select("item_id, quantity").in("item_id", ids).order("item_id").range(from, to),
    (row) => row.item_id,
  );
  const configurationBalancesPromise = fetchAllSupabaseRowsByChunks<
    string,
    ConfigurationBalanceRow
  >(
    configurationIds,
    (ids, from, to) => supabase.from("configuration_stock_balances").select("configuration_id, quantity").in("configuration_id", ids).order("configuration_id").range(from, to),
    (row) => row.configuration_id,
  );
  const servoModelsPromise = fetchAllSupabaseRowsByChunks<
    string,
    ServoModelRow
  >(
    servoModelIds,
    (ids, from, to) => supabase.from("servo_models").select("item_id, model").in("item_id", ids).order("item_id").range(from, to),
    (row) => row.item_id,
  );
  const [
    componentItemsResult,
    aliasesResult,
    stockBalancesResult,
    configurationBalancesResult,
    servoModelsResult,
  ] = await Promise.all([
    componentItemsPromise,
    aliasesPromise,
    stockBalancesPromise,
    configurationBalancesPromise,
    servoModelsPromise,
  ]);

  if (
    componentItemsResult.error ||
    aliasesResult.error ||
    stockBalancesResult.error ||
    configurationBalancesResult.error ||
    servoModelsResult.error
  ) {
    throw new AssistantDataError();
  }

  const itemById = new Map<string, ItemRow>();
  [
    ...exactItems,
    ...((componentItemsResult.data ?? []) as ItemRow[]),
  ].forEach((item) => itemById.set(item.id, item));

  return {
    items: Array.from(itemById.values()),
    bundles,
    servoModels: (servoModelsResult.data ?? []) as ServoModelRow[],
    stockBalances: (stockBalancesResult.data ?? []) as StockBalanceRow[],
    configurations,
    configurationCodes: (aliasesResult.data ??
      []) as CommercialConfigurationCodeRow[],
    configurationBalances: (configurationBalancesResult.data ??
      []) as ConfigurationBalanceRow[],
    repairCompatibilities: [],
  };
}

async function loadAssistantExactItemsSnapshot(
  queryCodes: string[],
): Promise<AssistantStockSnapshot> {
  const supabase = await createClient();
  const uniqueCodes = Array.from(new Set(queryCodes));
  const [itemsResult, exactCodesResult, allServoModelsResult, bundles] = await Promise.all([
    fetchAllSupabaseRows<ItemRow>(
      (from, to) => supabase.from("items").select("id, code, description, item_type, minimum_stock, is_active").in("code", uniqueCodes).eq("is_active", true).order("id").range(from, to),
      (row) => row.id,
    ),
    fetchAllSupabaseRows<CommercialConfigurationCodeRow>(
      (from, to) => supabase.from("commercial_configuration_codes").select("id, configuration_id, code, is_active").in("code", uniqueCodes).eq("is_active", true).order("id").range(from, to),
      (row) => row.id,
    ),
    fetchAllSupabaseRows<ServoModelRow>(
      (from, to) => supabase.from("servo_models").select("item_id, model").order("item_id").range(from, to),
      (row) => row.item_id,
    ),
    loadAssistantBundles(supabase, uniqueCodes).catch(() => {
      throw new AssistantDataError();
    }),
  ]);

  if (itemsResult.error || exactCodesResult.error || allServoModelsResult.error) {
    throw new AssistantDataError();
  }

  const requestedModels = new Set(
    queryCodes.map(normalizeServoModel).filter(Boolean),
  );
  const allServoModels = (allServoModelsResult.data ?? []) as ServoModelRow[];
  const matchingModelRows = allServoModels.filter((row) =>
    row.model ? requestedModels.has(normalizeServoModel(row.model)) : false,
  );
  const modelItemsResult = await fetchAllSupabaseRowsByChunks<string, ItemRow>(
    matchingModelRows.map((row) => row.item_id),
    (ids, from, to) => supabase.from("items").select("id, code, description, item_type, minimum_stock, is_active").in("id", ids).eq("is_active", true).order("id").range(from, to),
    (row) => row.id,
  );
  if (modelItemsResult.error) throw new AssistantDataError();

  const exactItemById = new Map<string, ItemRow>();
  [
    ...((itemsResult.data ?? []) as ItemRow[]),
    ...((modelItemsResult.data ?? []) as ItemRow[]),
  ].forEach((item) => exactItemById.set(item.id, item));
  const exactItems = Array.from(exactItemById.values());
  const exactCodes = (exactCodesResult.data ?? []) as CommercialConfigurationCodeRow[];
  const configurationSelect = "id, description, servo_id, installation_kit_id, minimum_stock, is_active, image_path";
  const configurationIds = Array.from(new Set(exactCodes.map((row) => row.configuration_id)));
  const servoIds = exactItems.filter((item) => item.item_type === "SERVO").map((item) => item.id);
  const kitIds = exactItems.filter((item) => item.item_type === "INSTALLATION_KIT").map((item) => item.id);
  const [exactConfigurations, servoConfigurations, kitConfigurations] = await Promise.all([
    fetchAllSupabaseRowsByChunks<string, CommercialConfigurationRow>(
      configurationIds,
      (ids, from, to) => supabase.from("commercial_configurations").select(configurationSelect).in("id", ids).order("id").range(from, to),
      (row) => row.id,
    ),
    fetchAllSupabaseRowsByChunks<string, CommercialConfigurationRow>(
      servoIds,
      (ids, from, to) => supabase.from("commercial_configurations").select(configurationSelect).in("servo_id", ids).order("id").range(from, to),
      (row) => row.id,
    ),
    fetchAllSupabaseRowsByChunks<string, CommercialConfigurationRow>(
      kitIds,
      (ids, from, to) => supabase.from("commercial_configurations").select(configurationSelect).in("installation_kit_id", ids).order("id").range(from, to),
      (row) => row.id,
    ),
  ]);
  if (exactConfigurations.error || servoConfigurations.error || kitConfigurations.error) throw new AssistantDataError();

  const configurationById = new Map<string, CommercialConfigurationRow>();
  [...(exactConfigurations.data ?? []), ...(servoConfigurations.data ?? []), ...(kitConfigurations.data ?? [])]
    .forEach((row) => configurationById.set(row.id, row));
  const configurations = Array.from(configurationById.values());
  const allConfigurationIds = configurations.map((row) => row.id);
  const componentItemIds = Array.from(new Set(configurations.flatMap((row) => [row.servo_id, row.installation_kit_id])));
  const relevantItemIds = Array.from(new Set([...exactItems.map((item) => item.id), ...componentItemIds]));
  const relevantServoIds = Array.from(
    new Set([
      ...servoIds,
      ...configurations.map((row) => row.servo_id),
    ]),
  );
  const [componentItems, aliases, balances, configurationBalances] = await Promise.all([
    fetchAllSupabaseRowsByChunks<string, ItemRow>(
      componentItemIds,
      (ids, from, to) => supabase.from("items").select("id, code, description, item_type, minimum_stock, is_active").in("id", ids).order("id").range(from, to),
      (row) => row.id,
    ),
    fetchAllSupabaseRowsByChunks<string, CommercialConfigurationCodeRow>(
      allConfigurationIds,
      (ids, from, to) => supabase.from("commercial_configuration_codes").select("id, configuration_id, code, is_active").in("configuration_id", ids).eq("is_active", true).order("id").range(from, to),
      (row) => row.id,
    ),
    fetchAllSupabaseRowsByChunks<string, StockBalanceRow>(
      relevantItemIds,
      (ids, from, to) => supabase.from("stock_balances").select("item_id, quantity").in("item_id", ids).order("item_id").range(from, to),
      (row) => row.item_id,
    ),
    fetchAllSupabaseRowsByChunks<string, ConfigurationBalanceRow>(
      allConfigurationIds,
      (ids, from, to) => supabase.from("configuration_stock_balances").select("configuration_id, quantity").in("configuration_id", ids).order("configuration_id").range(from, to),
      (row) => row.configuration_id,
    ),
  ]);
  if (componentItems.error || aliases.error || balances.error || configurationBalances.error) throw new AssistantDataError();

  const itemById = new Map<string, ItemRow>();
  [...exactItems, ...((componentItems.data ?? []) as ItemRow[])].forEach((item) => itemById.set(item.id, item));
  return {
    items: Array.from(itemById.values()),
    bundles,
    servoModels: allServoModels.filter((row) => relevantServoIds.includes(row.item_id)),
    stockBalances: (balances.data ?? []) as StockBalanceRow[],
    configurations,
    configurationCodes: (aliases.data ?? []) as CommercialConfigurationCodeRow[],
    configurationBalances: (configurationBalances.data ?? []) as ConfigurationBalanceRow[],
    repairCompatibilities: [],
  };
}

export async function consultAssistantCatalogMedia(
  rawCode: string,
): Promise<AssistantCatalogMediaBlock> {
  const queryCode = rawCode.trim().toLocaleUpperCase("pt-BR");

  if (!queryCode || queryCode.length > assistantQueryMaxLength) {
    throw new AssistantDataError();
  }

  const normalizedCode = normalizeSearch(queryCode);
  const snapshot = await loadAssistantCatalogMediaSnapshot(queryCode);
  const { physicalItems, configurations } = buildLookupCatalog(snapshot);
  const physicalMatches = physicalItems.filter(
    (item) => normalizeSearch(item.code) === normalizedCode,
  );
  const configurationMatches = configurations
    .filter((configuration) =>
      configuration.aliases.some(
        (alias) => normalizeSearch(alias) === normalizedCode,
      ),
    )
    .map((configuration) => ({
      ...configuration,
      matched_commercial_code:
        configuration.aliases.find(
          (alias) => normalizeSearch(alias) === normalizedCode,
        ) ?? configuration.aliases[0],
    }));
  const requestedConfigurationIds = new Set(
    configurationMatches.map((configuration) => configuration.configuration_id),
  );
  const requestedInstallationKitIds = new Set(
    physicalMatches
      .filter((item) => item.kind === "INSTALLATION_KIT")
      .map((item) => item.item_id),
  );
  const mediaMaps = await buildAssistantMediaMaps(
    snapshot,
    requestedConfigurationIds,
    requestedInstallationKitIds,
  );
  const results: AssistantCatalogMediaTarget[] = [
    ...physicalMatches.map((item) => {
      const compatibleImages =
        item.kind === "INSTALLATION_KIT"
          ? (mediaMaps.compatibleKitImagesByItemId.get(item.item_id) ?? [])
          : [];

      return {
        targetKind: "item" as const,
        targetId: item.item_id,
        displayCode: item.code,
        description: item.description,
        typeLabel: physicalItemTypeLabels[item.kind],
        href: buildInventoryTargetHref("item", item.item_id),
        mediaDescriptor:
          compatibleImages.length > 0
            ? ({
                kind: "compatible_kit_images",
                kitCode: item.code,
                options: compatibleImages,
              } satisfies AssistantMediaDescriptor)
            : null,
      };
    }),
    ...configurationMatches.map((configuration) => ({
      targetKind: "commercial_configuration" as const,
      targetId: configuration.configuration_id,
      displayCode: configuration.matched_commercial_code,
      description: configuration.description,
      typeLabel: customerFacingInventoryLabels.completeServoKit,
      href: buildInventoryTargetHref(
        "commercial_configuration",
        configuration.configuration_id,
      ),
      mediaDescriptor:
        mediaMaps.configurationImageById.get(
          configuration.configuration_id,
        ) ?? null,
    })),
  ].sort((first, second) => compareCodes(first.displayCode, second.displayCode));
  const inventoryHref =
    results.length === 1 ? results[0].href : "/estoque";

  if (results.length === 0) {
    return {
      kind: "catalog_media",
      queryCode,
      status: "NOT_FOUND",
      results: [],
      inventoryHref,
      fallbackText: `Não encontrei o código “${queryCode}” no catálogo.`,
    };
  }

  if (results.length > 1) {
    return {
      kind: "catalog_media",
      queryCode,
      status: "AMBIGUOUS",
      results,
      inventoryHref,
      fallbackText: [
        `Encontrei mais de um resultado para o código “${queryCode}”.`,
        ...results.map(
          (result) =>
            `Código ${result.displayCode}, ${result.description}, ${result.typeLabel}.`,
        ),
      ].join("\n"),
    };
  }

  const result = results[0];
  const hasMedia = result.mediaDescriptor !== null;

  return {
    kind: "catalog_media",
    queryCode,
    status: "FOUND",
    results,
    inventoryHref,
    fallbackText: hasMedia
      ? `Código ${result.displayCode}, ${result.description}. Foto disponível.`
      : `Encontrei o código ${result.displayCode}, mas ainda não há uma foto cadastrada para ${result.targetKind === "commercial_configuration" ? "essa configuração" : "esse item"}.`,
  };
}

function getInventorySummaryStatus(
  currentStock: number,
  minimumStock: number | null,
): Pick<
  AssistantInventoryItemSummaryTarget,
  "status" | "statusLabel" | "shortfall"
> {
  if (minimumStock === null) {
    return {
      status: "NO_MINIMUM",
      statusLabel: "Mínimo não definido",
      shortfall: null,
    };
  }

  const shortfall = Math.max(minimumStock - currentStock, 0);

  if (currentStock === 0) {
    return { status: "ZERO", statusLabel: "Zerado", shortfall };
  }

  if (currentStock <= minimumStock) {
    return { status: "LOW", statusLabel: "Baixo", shortfall };
  }

  return { status: "OK", statusLabel: "Em estoque", shortfall };
}

function getSummaryStockUnitLabel(
  type: AssistantInventoryItemSummaryTarget["itemType"],
  quantity: number,
) {
  switch (type) {
    case "COMMERCIAL_BUNDLE":
      return quantity === 1 ? "conjunto pronto" : "conjuntos prontos";
    case "COMPLETE_BOX":
      return quantity === 1
        ? "Servo com kit montado"
        : "Servos com kit montados";
    case "SERVO":
      return quantity === 1
        ? customerFacingInventoryLabels.looseServo
        : customerFacingInventoryLabels.looseServos;
    case "INSTALLATION_KIT":
      return quantity === 1
        ? "Kit de instalação"
        : "Kits de instalação";
    case "REPAIR_KIT":
      return quantity === 1 ? "Jogo de reparo" : "Jogos de reparo";
    case "LOOSE_PART":
      return quantity === 1 ? "unidade" : "unidades";
  }
}

export function getInventoryMinimumNote(
  target: Pick<AssistantInventoryItemSummaryTarget, "currentStock" | "minimumStock">,
) {
  const { currentStock, minimumStock } = target;
  if (minimumStock === null || minimumStock <= 0) return "";
  return currentStock <= minimumStock
    ? ` O mínimo é ${minimumStock}, então vale repor.`
    : ` O mínimo é ${minimumStock}, então está tudo certo.`;
}

function getInventorySummaryPrimaryText(
  metric: AssistantInventoryItemSummaryMetric,
  target: AssistantInventoryItemSummaryTarget,
) {
  const code = target.displayCode;

  switch (metric) {
    case "CAPACITY":
      return target.maximumAssemblable === undefined
        ? `Informe o código comercial para consultar a capacidade de montagem de ${code}.`
        : `Com os componentes livres, você consegue montar ${target.maximumAssemblable} ${target.itemType === "COMMERCIAL_BUNDLE" ? "conjuntos" : "Servos com kit"} ${code}. Isso não é saldo pronto.`;
    case "MINIMUM":
      return target.minimumStock === null
        ? `O código ${code} não possui estoque mínimo definido.`
        : `O estoque mínimo do código ${code} é ${target.minimumStock}. Hoje você tem ${target.currentStock}.`;
    case "STATUS":
      return `O código ${code} está com a situação “${target.statusLabel}”: você tem ${target.currentStock}${target.minimumStock === null ? " e não há mínimo definido" : ` e o mínimo é ${target.minimumStock}`}.`;
    case "SHORTFALL":
      if (target.minimumStock === null) {
        return `O código ${code} não possui estoque mínimo definido.`;
      }

      return target.shortfall && target.shortfall > 0
        ? `${target.shortfall === 1 ? "Falta 1 unidade" : `Faltam ${target.shortfall} unidades`} do código ${code} para atingir o mínimo. Você tem ${target.currentStock} e o mínimo é ${target.minimumStock}.`
        : `O estoque do código ${code} já atingiu o mínimo definido.`;
    case "DESCRIPTION":
      return `O código ${code} é ${target.description}, classificado como ${target.typeLabel}.`;
    case "COMPOSITION":
      if (target.bundleRecipe) {
        return `O conjunto ${code} é formado por ${target.bundleRecipe.map((component) => `${component.quantity_per_bundle} × ${component.code}`).join(", ")}.`;
      }
      return target.composition
        ? `O Servo com kit ${code} é formado pelo Servo ${target.composition.servoCode} e pelo Kit de instalação ${target.composition.installationKitCode}.`
        : `O código ${code} é um item sem kit e não representa um Servo com kit.`;
    case "STOCK":
      if (target.itemType === "COMMERCIAL_BUNDLE") {
        return `Você possui ${target.currentStock} ${target.currentStock === 1 ? "conjunto" : "conjuntos"} ${code} ${target.currentStock === 1 ? "pronto" : "prontos"}.${getInventoryMinimumNote(target)}`;
      }
      if (target.itemType === "COMPLETE_BOX") {
        return target.currentStock === 1
          ? `Você possui 1 Servo com kit ${code} montado.${getInventoryMinimumNote(target)}`
          : `Você possui ${target.currentStock} Servos com kit ${code} montados.${getInventoryMinimumNote(target)}`;
      }

      if (target.itemType === "LOOSE_PART") {
        return `Você possui ${target.currentStock} ${target.stockUnitLabel} da Peça avulsa ${code} em estoque.${getInventoryMinimumNote(target)}`;
      }

      return `Você possui ${target.currentStock} ${target.stockUnitLabel} do código ${code} em estoque.${getInventoryMinimumNote(target)}`;
  }
}

function getInventorySummaryFallback(
  target: AssistantInventoryItemSummaryTarget,
) {
  const minimum =
    target.minimumStock === null ? "não definido" : target.minimumStock;
  const composition = target.composition
    ? ` Servo ${target.composition.servoCode}, ${target.composition.servoDescription}, separado disponível: ${target.composition.servoSeparateStock ?? "não informado"}; Kit de instalação ${target.composition.installationKitCode}, ${target.composition.installationKitDescription}, separado disponível: ${target.composition.installationKitSeparateStock ?? "não informado"}.`
    : "";
  const usedIn = target.usedIn?.length
    ? ` Usado em: ${target.usedIn.map((usage) => usage.codes.join("/")).join(", ")}.`
    : "";

  const recipe = target.bundleRecipe ? ` Receita: ${target.bundleRecipe.map((component) => `${component.quantity_per_bundle} × ${component.code}`).join(", ")}. Capacidade com componentes livres: ${target.maximumAssemblable}.` : "";
  return `Código ${target.displayCode}, ${target.typeLabel}, ${target.description}. Estoque atual: ${target.currentStock} ${target.stockUnitLabel}. Mínimo: ${minimum}. Situação: ${target.statusLabel}.${composition}${usedIn}${recipe}`;
}

function bundleSummaryTarget(
  bundle: AssistantCommercialBundleResult,
  normalizedCode: string,
): AssistantInventoryItemSummaryTarget {
  const minimumStock = bundle.minimum_stock;
  return {
    targetKind: "commercial_bundle",
    targetId: bundle.bundle_id,
    displayCode: bundle.aliases.find((code) => normalizeSearch(code) === normalizedCode) ?? bundle.code,
    itemType: "COMMERCIAL_BUNDLE",
    typeLabel: "Conjunto",
    description: bundle.description,
    currentStock: bundle.ready_quantity,
    minimumStock,
    stockUnitLabel: getSummaryStockUnitLabel("COMMERCIAL_BUNDLE", bundle.ready_quantity),
    ...(bundle.state === "EMPTY"
      ? { status: "EMPTY" as const, statusLabel: "Sem conjuntos prontos", shortfall: 0 }
      : getInventorySummaryStatus(bundle.ready_quantity, minimumStock)),
    // The current Inventory route has no bundle target parameter. Never pretend
    // that a bundle UUID identifies a configuration: link to the real Inventory.
    href: "/estoque",
    mediaDescriptor: null,
    bundleRecipe: bundle.recipe,
    maximumAssemblable: bundle.maximum_assemblable,
  };
}

const maximumServoModelConfigurations = 6;

export async function consultAssistantServoModelInventory(
  rawModel: string,
): Promise<AssistantServoModelInventoryBreakdownBlock | null> {
  const normalizedModel = normalizeServoModel(rawModel);

  if (
    !normalizedModel ||
    rawModel.trim().length > assistantQueryMaxLength
  ) {
    return null;
  }

  const snapshot = await loadAssistantStockSnapshot();
  const { physicalItems, configurations } = buildLookupCatalog(snapshot);
  const matchingServos = physicalItems
    .filter(
      (item): item is AssistantPhysicalItemResult & { kind: "SERVO" } =>
        item.kind === "SERVO" &&
        matchesServoModel(normalizedModel, item.model),
    )
    .sort((first, second) => compareCodes(first.code, second.code));
  const matchingConfigurations = configurations
    .filter((configuration) =>
      matchesServoModel(normalizedModel, configuration.servo.model),
    )
    .sort(
      (first, second) =>
        compareCodes(first.aliases[0], second.aliases[0]) ||
        first.configuration_id.localeCompare(second.configuration_id),
    );

  if (
    matchingServos.length > 1 ||
    matchingServos.length === 0
  ) {
    return null;
  }

  const officialModel =
    matchingServos[0]?.model?.trim() ||
    matchingConfigurations[0]?.servo.model?.trim();

  if (
    !officialModel ||
    normalizeServoModel(officialModel) !== normalizedModel
  ) {
    return null;
  }

  const looseQuantity = matchingServos[0].loose_quantity;
  const mountedQuantity = matchingServos[0].mounted_quantity;
  const totalQuantity = matchingServos[0].total_quantity;

  if (
    mountedQuantity === undefined ||
    totalQuantity === undefined ||
    totalQuantity !== looseQuantity + mountedQuantity
  ) {
    return null;
  }

  const bareServo = matchingServos[0]
    ? ({
        targetKind: "item",
        targetId: matchingServos[0].item_id,
        displayCode: matchingServos[0].code,
        itemType: "SERVO",
        typeLabel: customerFacingInventoryLabels.looseServo,
        description: officialModel,
        currentStock: matchingServos[0].loose_quantity,
        minimumStock:
          matchingServos[0].minimum_stock > 0
            ? matchingServos[0].minimum_stock
            : null,
        stockUnitLabel: getSummaryStockUnitLabel(
          "SERVO",
          matchingServos[0].loose_quantity,
        ),
        ...getInventorySummaryStatus(
          matchingServos[0].loose_quantity,
          matchingServos[0].minimum_stock > 0
            ? matchingServos[0].minimum_stock
            : null,
        ),
        href: buildInventoryTargetHref(
          "item",
          matchingServos[0].item_id,
        ),
        mediaDescriptor: null,
      } satisfies NonNullable<
        AssistantServoModelInventoryBreakdownBlock["bareServo"]
      >)
    : null;
  const configurationTargets = matchingConfigurations.map(
    (configuration) => {
      const minimumStock =
        configuration.minimum_stock > 0
          ? configuration.minimum_stock
          : null;
      const target = {
        targetKind: "commercial_configuration" as const,
        targetId: configuration.configuration_id,
        displayCode: configuration.aliases[0],
        itemType: "COMPLETE_BOX" as const,
        typeLabel: customerFacingInventoryLabels.completeServoKit,
        description: `${officialModel} + ${configuration.installation_kit.code}`,
        currentStock: configuration.assembled_quantity,
        minimumStock,
        stockUnitLabel: getSummaryStockUnitLabel(
          "COMPLETE_BOX",
          configuration.assembled_quantity,
        ),
        ...getInventorySummaryStatus(
          configuration.assembled_quantity,
          minimumStock,
        ),
        href: buildInventoryTargetHref(
          "commercial_configuration",
          configuration.configuration_id,
        ),
        mediaDescriptor: null,
        composition: {
          servoCode: configuration.servo.code,
          servoDescription: configuration.servo.description,
          servoSeparateStock: configuration.servo.loose_quantity,
          installationKitCode: configuration.installation_kit.code,
          installationKitDescription:
            configuration.installation_kit.description,
          installationKitSeparateStock:
            configuration.installation_kit.loose_quantity,
        },
      };

      return {
        target,
        aliases: configuration.aliases,
      };
    },
  );

  if (
    configurationTargets.reduce(
      (sum, configuration) => sum + configuration.target.currentStock,
      0,
    ) !== mountedQuantity
  ) {
    return null;
  }

  const shownConfigurations = configurationTargets.slice(
    0,
    maximumServoModelConfigurations,
  );
  const fallbackLines = [
    `Estoque do modelo ${officialModel}.`,
    ...(bareServo
      ? [
          `${customerFacingInventoryLabels.looseServo}, Cód. ${bareServo.displayCode}: ${bareServo.currentStock}.`,
        ]
      : []),
    ...shownConfigurations.map(
      ({ target, aliases }) =>
        `${customerFacingInventoryLabels.completeServoKit}, Cód. ${aliases.join(" / ")}: ${target.currentStock}.`,
    ),
    ...(configurationTargets.length > shownConfigurations.length
      ? [
          `Mais ${configurationTargets.length - shownConfigurations.length} configurações disponíveis no Estoque.`,
        ]
      : []),
  ];

  return {
    kind: "servo_model_inventory_breakdown",
    scope: "FULL_MODEL",
    model: {
      official: officialModel,
      normalized: normalizedModel,
    },
    bareServo,
    looseQuantity,
    mountedQuantity,
    totalQuantity,
    configurations: shownConfigurations,
    totalConfigurations: configurationTargets.length,
    remainingConfigurations:
      configurationTargets.length - shownConfigurations.length,
    inventoryHref: "/estoque",
    fallbackText: fallbackLines.join("\n"),
  };
}

export async function consultAssistantInventoryItemSummary(
  rawCode: string,
  metric: AssistantInventoryItemSummaryMetric,
  snapshotReader: (
    queryCode: string,
  ) => Promise<AssistantStockSnapshot> = loadAssistantExactItemSnapshot,
): Promise<AssistantInventoryItemSummaryBlock> {
  const queryCode = rawCode.trim().toLocaleUpperCase("pt-BR");

  if (!queryCode || queryCode.length > assistantQueryMaxLength) {
    throw new AssistantDataError();
  }

  const normalizedCode = normalizeSearch(queryCode);
  const snapshot = await snapshotReader(queryCode);
  const { physicalItems, configurations, bundles } = buildLookupCatalog(snapshot);
  const configurationRowById = new Map(
    snapshot.configurations.map((configuration) => [
      configuration.id,
      configuration,
    ]),
  );
  const physicalMatches = physicalItems.filter(
    (item) => normalizeSearch(item.code) === normalizedCode,
  );
  const configurationMatches = configurations
    .filter((configuration) =>
      configuration.aliases.some(
        (alias) => normalizeSearch(alias) === normalizedCode,
      ),
    )
    .map((configuration) => ({
      ...configuration,
      matched_commercial_code:
        configuration.aliases.find(
          (alias) => normalizeSearch(alias) === normalizedCode,
        ) ?? configuration.aliases[0],
    }));
  const requestedConfigurationIds = new Set(
    configurationMatches.map((configuration) => configuration.configuration_id),
  );
  const requestedInstallationKitIds = new Set(
    physicalMatches
      .filter((item) => item.kind === "INSTALLATION_KIT")
      .map((item) => item.item_id),
  );
  const mediaMaps = await buildAssistantMediaMaps(
    snapshot,
    requestedConfigurationIds,
    requestedInstallationKitIds,
  );
  const physicalTargets: AssistantInventoryItemSummaryTarget[] =
    physicalMatches.map((item) => {
      const currentStock =
        item.kind === "SERVO" || item.kind === "INSTALLATION_KIT"
          ? (item.total_quantity ?? item.loose_quantity)
          : item.loose_quantity;
      const minimumStock =
        item.minimum_stock > 0 ? item.minimum_stock : null;
      const compatibleImages =
        item.kind === "INSTALLATION_KIT"
          ? (mediaMaps.compatibleKitImagesByItemId.get(item.item_id) ?? [])
          : [];

      const usedIn =
        item.kind === "SERVO" || item.kind === "INSTALLATION_KIT"
          ? configurations
              .filter((configuration) => {
                const row = configurationRowById.get(
                  configuration.configuration_id,
                );
                return item.kind === "SERVO"
                  ? row?.servo_id === item.item_id
                  : row?.installation_kit_id === item.item_id;
              })
              .map((configuration) => ({
                configurationId: configuration.configuration_id,
                codes: configuration.aliases,
                description: configuration.description,
                href: buildInventoryTargetHref(
                  "commercial_configuration",
                  configuration.configuration_id,
                ),
              }))
          : undefined;

      return {
        targetKind: "item",
        targetId: item.item_id,
        displayCode: item.code,
        itemType: item.kind,
        typeLabel: physicalItemTypeLabels[item.kind],
        description: item.description,
        currentStock,
        minimumStock,
        stockUnitLabel: getSummaryStockUnitLabel(item.kind, currentStock),
        ...getInventorySummaryStatus(currentStock, minimumStock),
        href: buildInventoryTargetHref("item", item.item_id),
        mediaDescriptor:
          compatibleImages.length > 0
            ? {
                kind: "compatible_kit_images",
                kitCode: item.code,
                options: compatibleImages,
              }
            : null,
        ...(usedIn && usedIn.length > 0 ? { usedIn } : {}),
      };
    });
  const configurationTargets: AssistantInventoryItemSummaryTarget[] =
    configurationMatches.map((configuration) => {
      const currentStock = configuration.assembled_quantity;
      const minimumStock =
        configuration.minimum_stock > 0
          ? configuration.minimum_stock
          : null;

      return {
        targetKind: "commercial_configuration",
        targetId: configuration.configuration_id,
        displayCode: configuration.matched_commercial_code,
        itemType: "COMPLETE_BOX",
        maximumAssemblable: configuration.maximum_assemblable,
        typeLabel: customerFacingInventoryLabels.completeServoKit,
        description: configuration.description,
        currentStock,
        minimumStock,
        stockUnitLabel: getSummaryStockUnitLabel(
          "COMPLETE_BOX",
          currentStock,
        ),
        ...getInventorySummaryStatus(currentStock, minimumStock),
        href: buildInventoryTargetHref(
          "commercial_configuration",
          configuration.configuration_id,
        ),
        mediaDescriptor:
          mediaMaps.configurationImageById.get(
            configuration.configuration_id,
          ) ?? null,
        composition: {
          servoCode: configuration.servo.code,
          servoDescription: configuration.servo.description,
          servoSeparateStock: configuration.servo.loose_quantity,
          installationKitCode: configuration.installation_kit.code,
          installationKitDescription:
            configuration.installation_kit.description,
          installationKitSeparateStock:
            configuration.installation_kit.loose_quantity,
        },
      };
    });
  const bundleTargets = bundles.filter((bundle) => bundle.aliases.some((code) => normalizeSearch(code) === normalizedCode)).map((bundle) => bundleSummaryTarget(bundle, normalizedCode));
  const results = [...physicalTargets, ...configurationTargets, ...bundleTargets].sort(
    (first, second) =>
      compareCodes(first.displayCode, second.displayCode) ||
      first.targetKind.localeCompare(second.targetKind) ||
      first.targetId.localeCompare(second.targetId),
  );
  const status =
    results.length === 0
      ? "NOT_FOUND"
      : results.length === 1
        ? "FOUND"
        : "AMBIGUOUS";
  const inventoryHref =
    results.length === 1 ? results[0].href : "/estoque";

  if (status === "NOT_FOUND") {
    const message = `Não encontrei o código “${queryCode}” no catálogo.`;

    return {
      kind: "inventory_item_summary",
      queryCode,
      status,
      metric,
      results,
      inventoryHref,
      primaryText: message,
      fallbackText: message,
    };
  }

  if (status === "AMBIGUOUS") {
    const primaryText = `Encontrei mais de um cadastro para o código “${queryCode}”. Escolha o resultado correto.`;

    return {
      kind: "inventory_item_summary",
      queryCode,
      status,
      metric,
      results,
      inventoryHref,
      primaryText,
      fallbackText: [
        primaryText,
        ...results.map(getInventorySummaryFallback),
      ].join("\n"),
    };
  }

  const target = results[0];

  return {
    kind: "inventory_item_summary",
    queryCode,
    status,
    metric,
    results,
    inventoryHref,
    primaryText: getInventorySummaryPrimaryText(metric, target),
    fallbackText: target.targetKind === "commercial_bundle" || metric === "CAPACITY"
      ? `${getInventorySummaryPrimaryText(metric, target)}\n${getInventorySummaryFallback(target)}`
      : getInventorySummaryFallback(target),
  };
}

export async function consultAssistantInventoryMultiItemSummary(
  rawCodes: string[],
  metric: AssistantInventoryItemSummaryMetric,
  snapshotReader: (
    queryCodes: string[],
  ) => Promise<AssistantStockSnapshot> = loadAssistantExactItemsSnapshot,
): Promise<AssistantInventoryMultiItemSummaryBlock> {
  if (metric !== "STOCK" || rawCodes.length < 2 || rawCodes.length > 20) {
    throw new AssistantDataError();
  }

  const requestedCodes = rawCodes.map((code) => code.trim()).filter(Boolean);
  if (requestedCodes.length !== rawCodes.length) throw new AssistantDataError();
  const normalizedCodes = requestedCodes.map((code) =>
    code.toLocaleUpperCase("pt-BR"),
  );
  if (normalizedCodes.some((code) => code.length > assistantQueryMaxLength)) {
    throw new AssistantDataError();
  }

  const snapshot = await snapshotReader(normalizedCodes);
  const { physicalItems, configurations, bundles } = buildLookupCatalog(snapshot);
  const rawEntries: AssistantInventoryMultiItemEntry[] = requestedCodes.map(
    (requestedCode, index) => {
      const normalizedCode = normalizeSearch(normalizedCodes[index]);
      const exactPhysicalMatches = physicalItems.filter(
        (item) => normalizeSearch(item.code) === normalizedCode,
      );
      const exactConfigurationMatches = configurations.filter(
        (configuration) => configuration.aliases.some(
          (alias) => normalizeSearch(alias) === normalizedCode,
        ),
      );
      const bundleMatches = bundles.filter((bundle) => bundle.aliases.some((code) => normalizeSearch(code) === normalizedCode));
      const hasExactMatch = bundleMatches.length > 0 ||
        exactPhysicalMatches.length > 0 ||
        exactConfigurationMatches.length > 0;
      const physicalMatches = hasExactMatch
        ? exactPhysicalMatches.map((item) => ({ item, matchedByModel: false }))
        : physicalItems.flatMap((item) =>
            item.kind === "SERVO" &&
            matchesServoModel(normalizedCodes[index], item.model)
              ? [{ item, matchedByModel: true }]
              : [],
          );
      const configurationMatches = hasExactMatch
        ? exactConfigurationMatches
        : configurations.filter((configuration) =>
            matchesServoModel(
              normalizedCodes[index],
              configuration.servo.model,
            ),
          );
      const physicalTargets = physicalMatches.map(({ item, matchedByModel }) => {
        const currentStock =
          matchedByModel && item.kind === "SERVO"
            ? item.loose_quantity
            : item.kind === "SERVO" || item.kind === "INSTALLATION_KIT"
            ? (item.total_quantity ?? item.loose_quantity)
            : item.loose_quantity;
        const minimumStock = item.minimum_stock > 0 ? item.minimum_stock : null;
        return {
          targetKind: "item" as const,
          targetId: item.item_id,
          displayCode: item.code,
          itemType: item.kind,
          typeLabel: physicalItemTypeLabels[item.kind],
          description: item.description,
          currentStock,
          minimumStock,
          stockUnitLabel: getSummaryStockUnitLabel(item.kind, currentStock),
          ...getInventorySummaryStatus(currentStock, minimumStock),
          href: buildInventoryTargetHref("item", item.item_id),
          mediaDescriptor: null,
        } satisfies AssistantInventoryItemSummaryTarget;
      });
      const configurationTargets = configurationMatches.map((configuration) => {
        const currentStock = configuration.assembled_quantity;
        const minimumStock = configuration.minimum_stock > 0 ? configuration.minimum_stock : null;
        return {
          targetKind: "commercial_configuration" as const,
          targetId: configuration.configuration_id,
          displayCode:
            configuration.aliases.find(
              (alias) => normalizeSearch(alias) === normalizedCode,
            ) ?? configuration.aliases[0],
          itemType: "COMPLETE_BOX" as const,
          typeLabel: customerFacingInventoryLabels.completeServoKit,
          description: configuration.description,
          currentStock,
          minimumStock,
          stockUnitLabel: getSummaryStockUnitLabel("COMPLETE_BOX", currentStock),
          ...getInventorySummaryStatus(currentStock, minimumStock),
          href: buildInventoryTargetHref(
            "commercial_configuration",
            configuration.configuration_id,
          ),
          mediaDescriptor: null,
          composition: {
            servoCode: configuration.servo.code,
            servoDescription: configuration.servo.description,
            servoSeparateStock: configuration.servo.loose_quantity,
            installationKitCode: configuration.installation_kit.code,
            installationKitDescription: configuration.installation_kit.description,
            installationKitSeparateStock:
              configuration.installation_kit.loose_quantity,
          },
        } satisfies AssistantInventoryItemSummaryTarget;
      });
      const results = [...physicalTargets, ...configurationTargets, ...bundleMatches.map((bundle) => bundleSummaryTarget(bundle, normalizedCode))].sort(
        (first, second) =>
          compareCodes(first.displayCode, second.displayCode) ||
          first.targetKind.localeCompare(second.targetKind) ||
          first.targetId.localeCompare(second.targetId),
      );
      const status =
        results.length === 0
          ? "NOT_FOUND" as const
          : results.length === 1
            ? "FOUND" as const
            : "AMBIGUOUS" as const;
      const matchedConfiguration =
        status === "FOUND" && results[0].targetKind === "commercial_configuration"
          ? configurationMatches.find(
              (configuration) =>
                configuration.configuration_id === results[0].targetId,
            ) ?? null
          : null;

      return {
        requestedCodes: [requestedCode],
        normalizedCode: normalizedCodes[index],
        status,
        results,
        resolvedCode: status === "FOUND" ? results[0].displayCode : null,
        equivalentCodes: matchedConfiguration?.aliases ?? (status === "FOUND" && results[0].targetKind === "commercial_bundle" ? bundleMatches[0].aliases : []),
        ...(matchedConfiguration
          ? {
              commercialDetails: {
                mountedQuantity: matchedConfiguration.assembled_quantity,
                servoCode: matchedConfiguration.servo.code,
                servoDescription: matchedConfiguration.servo.description,
                servoLooseQuantity: matchedConfiguration.servo.loose_quantity,
                installationKitCode: matchedConfiguration.installation_kit.code,
                installationKitDescription:
                  matchedConfiguration.installation_kit.description,
                installationKitLooseQuantity:
                  matchedConfiguration.installation_kit.loose_quantity,
                maximumAssemblable: matchedConfiguration.maximum_assemblable,
              },
            }
          : {}),
      };
    },
  );

  const entries: AssistantInventoryMultiItemEntry[] = [];
  const entryByLogicalTarget = new Map<string, AssistantInventoryMultiItemEntry>();
  rawEntries.forEach((entry) => {
    const key =
      entry.status === "FOUND"
        ? `${entry.results[0].targetKind}:${entry.results[0].targetId}`
        : `${entry.status}:${normalizeSearch(entry.normalizedCode)}`;
    const existing = entryByLogicalTarget.get(key);
    if (existing) {
      existing.requestedCodes.push(...entry.requestedCodes);
      return;
    }
    entryByLogicalTarget.set(key, entry);
    entries.push(entry);
  });

  const fallbackText = [
    "Estoque consultado.",
    ...entries.map((entry) => {
      const requested = entry.requestedCodes.join(" / ");
      if (entry.status === "NOT_FOUND") return `${requested}: não encontrado.`;
      if (entry.status === "AMBIGUOUS") {
        return `${requested}: ambíguo (${entry.results.map((result) => result.displayCode).join(", ")}).`;
      }
      if (entry.commercialDetails) {
        const details = entry.commercialDetails;
        return `${requested}: ${details.mountedQuantity} montados; Servo ${details.servoCode} sem kit: ${details.servoLooseQuantity}; Kit ${details.installationKitCode} avulso: ${details.installationKitLooseQuantity}; pode montar: ${details.maximumAssemblable}.`;
      }
      return `${requested}: ${entry.results[0].currentStock} ${entry.results[0].stockUnitLabel}.`;
    }),
  ].join("\n");

  return {
    kind: "inventory_multi_item_summary",
    metric,
    entries,
    requestedCount: requestedCodes.length,
    inventoryHref: "/estoque",
    fallbackText,
  };
}

export async function consultAssistantStockSummary(): Promise<AssistantStockSummaryResult> {
  const result = await loadHomeData();

  if (result.error || !result.data) {
    throw new AssistantDataError();
  }

  return {
    complete_boxes: result.data.summary.completeBoxesTotal,
    loose_servos: result.data.summary.looseServoTotal,
    loose_installation_kits: result.data.summary.looseKitTotal,
    repair_kits: result.data.summary.repairKitTotal,
    loose_parts: result.data.summary.loosePartTotal,
    low_stock: result.data.summary.lowStockItems,
    out_of_stock: result.data.summary.outOfStockItems,
  };
}

export async function consultAssistantLowStock(): Promise<AssistantInventoryAlertsBlock> {
  const snapshot = await loadAssistantStockSnapshot();
  const {
    activeItems,
    modelByItemId,
    physicalStockByItemId,
    activeAliasesByConfigurationId,
    assembledQuantityByConfigurationId,
  } = buildLookupCatalog(snapshot);
  const itemById = new Map(snapshot.items.map((item) => [item.id, item]));
  const attentionItems: AssistantStockAttentionItem[] = activeItems
    .flatMap((item) => {
      const currentQuantity =
        physicalStockByItemId.get(item.id)?.totalQuantity ?? 0;

      if (
        item.minimum_stock <= 0 ||
        currentQuantity > item.minimum_stock
      ) {
        return [];
      }

      return [
        {
          target_kind: "item" as const,
          target_id: item.id,
          type: item.item_type,
          code: item.code,
          description:
            item.item_type === "SERVO" && modelByItemId.get(item.id)
              ? `${item.description} (${modelByItemId.get(item.id)})`
              : item.description,
          current_quantity: currentQuantity,
          minimum_stock: item.minimum_stock,
          status: currentQuantity === 0 ? ("ZERO" as const) : ("LOW" as const),
        },
      ];
    });

  snapshot.configurations.forEach((configuration) => {
    const aliases =
      activeAliasesByConfigurationId.get(configuration.id) ?? [];
    const servo = itemById.get(configuration.servo_id);
    const installationKit = itemById.get(configuration.installation_kit_id);
    const currentQuantity =
      assembledQuantityByConfigurationId.get(configuration.id) ?? 0;
    const state = getConfigurationStockState(
      currentQuantity,
      configuration.minimum_stock,
    );

    if (
      !configuration.is_active ||
      servo?.is_active !== true ||
      installationKit?.is_active !== true ||
      aliases.length === 0 ||
      configuration.minimum_stock <= 0 ||
      (state !== "LOW" && state !== "ZERO")
    ) {
      return;
    }

    attentionItems.push({
      target_kind: "commercial_configuration",
      target_id: configuration.id,
      type: "COMMERCIAL_CONFIGURATION",
      code: aliases[0],
      aliases,
      description:
        configuration.description?.trim() ||
        `${servo.description} + ${installationKit.code}`,
      current_quantity: currentQuantity,
      minimum_stock: configuration.minimum_stock,
      status: state,
    });
  });

  attentionItems.sort(
    (first, second) =>
      (first.status === second.status
        ? 0
        : first.status === "ZERO"
          ? -1
          : 1) || compareCodes(first.code, second.code),
  );
  const zeroCount = attentionItems.filter(
    (item) => item.status === "ZERO",
  ).length;
  const lowCount = attentionItems.length - zeroCount;
  const displayedItems = attentionItems.slice(0, 10);
  const remainingCount = attentionItems.length - displayedItems.length;
  const requestedConfigurationIds = new Set(
    displayedItems
      .filter((item) => item.target_kind === "commercial_configuration")
      .map((item) => item.target_id),
  );
  const requestedInstallationKitIds = new Set(
    displayedItems
      .filter((item) => item.type === "INSTALLATION_KIT")
      .map((item) => item.target_id),
  );
  const mediaMaps = await buildAssistantMediaMaps(
    snapshot,
    requestedConfigurationIds,
    requestedInstallationKitIds,
  );
  const cards: AssistantInventoryAlertCard[] = displayedItems.map((item) => {
    const compatibleImages =
      item.type === "INSTALLATION_KIT"
        ? (mediaMaps.compatibleKitImagesByItemId.get(item.target_id) ?? [])
        : [];
    const mediaDescriptor: AssistantMediaDescriptor | null =
      item.target_kind === "commercial_configuration"
        ? (mediaMaps.configurationImageById.get(item.target_id) ?? null)
        : compatibleImages.length > 0
          ? {
              kind: "compatible_kit_images",
              kitCode: item.code,
              options: compatibleImages,
            }
          : null;

    return {
      targetKind: item.target_kind,
      targetId: item.target_id,
      displayCode: item.code,
      description: item.description,
      currentStock: item.current_quantity,
      minimumStock: item.minimum_stock,
      status: item.status,
      href: buildInventoryTargetHref(
        item.target_kind,
        item.target_id,
        true,
      ),
      mediaDescriptor,
    };
  });

  return {
    kind: "inventory_alerts",
    title: "Itens para repor",
    summary: {
      zeroCount,
      lowCount,
      totalCount: attentionItems.length,
    },
    zeroItems: cards.filter((item) => item.status === "ZERO"),
    lowItems: cards.filter((item) => item.status === "LOW"),
    remainingCount,
    inventoryHref: "/estoque?status=attention",
    fallbackText: getAttentionFallbackText(
      displayedItems,
      zeroCount,
      lowCount,
      remainingCount,
    ),
  };
}
