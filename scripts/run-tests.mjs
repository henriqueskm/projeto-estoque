// Runs every tests/*.test.mjs suite with the loader it was written for.
// Suites that mock Next/Supabase modules need their own loader in tests/;
// the rest use the shared alias loader. Usage: npm test [-- <name filter>...]
import { spawnSync } from "node:child_process";
import { readdirSync } from "node:fs";

const defaultLoader = "./evals/assistant/node-alias-loader.mjs";

const loaderBySuite = {
  "ai-media-photo-route": "./tests/ai-media-route-loader.mjs",
  "ai-media-route": "./tests/ai-media-route-loader.mjs",
  "assistant-attention-ui": "./tests/bundle-inventory-loader.mjs",
  "assistant-commercial-bundles": "./tests/assistant-bundles-loader.mjs",
  "bulk-safisa-pickup": "./tests/bulk-safisa-pickup-loader.mjs",
  "bundle-inventory": "./tests/bundle-inventory-loader.mjs",
  "configuration-image": "./tests/configuration-image-loader.mjs",
  "instant-navigation": "./tests/bundle-inventory-loader.mjs",
  "inventory-report": "./tests/inventory-report-loader.mjs",
  "mobile-semantic-back": "./tests/bundle-inventory-loader.mjs",
  "mobile-ux-polish": "./tests/bundle-inventory-loader.mjs",
  "pagination-consumers": "./tests/pagination-completeness-loader.mjs",
  "physical-catalog-management": "./tests/physical-catalog-management-loader.mjs",
  "physical-catalog-registration": "./tests/bundle-inventory-loader.mjs",
  "route-transient-state": "./tests/bundle-inventory-loader.mjs",
  "safisa-portal-ui": "./tests/safisa-portal-ui-loader.mjs",
  "shared-catalog-cache": "./tests/shared-catalog-cache-loader.mjs",
  "statistics-data-pagination": "./tests/statistics-data-loader.mjs",
  "stock-adjustment-stale-conflict": "./tests/stock-adjustment-stale-conflict-loader.mjs",
  "supplier-order-auto-finalization": "./tests/supplier-order-stale-conflict-loader.mjs",
  "supplier-order-edit-persistence": "./tests/supplier-order-stale-conflict-loader.mjs",
  "supplier-order-edit-persistence.integration": "./tests/supplier-order-stale-conflict-loader.mjs",
  "supplier-order-stale-conflict": "./tests/supplier-order-stale-conflict-loader.mjs",
  "ui-layout-regressions": "./tests/bundle-inventory-loader.mjs",
  "workspace-state": "./tests/bundle-inventory-loader.mjs",
};

const filters = process.argv.slice(2);
const suites = readdirSync("tests")
  .filter((file) => file.endsWith(".test.mjs"))
  .map((file) => file.slice(0, -".test.mjs".length))
  .filter((name) => !filters.length || filters.some((filter) => name.includes(filter)))
  .sort();

for (const name of Object.keys(loaderBySuite)) {
  if (!suites.includes(name) && !filters.length) {
    console.error(`run-tests: loader mapped for missing suite "${name}"`);
    process.exit(1);
  }
}

const groups = new Map();
for (const name of suites) {
  const loader = loaderBySuite[name] ?? defaultLoader;
  groups.set(loader, [...(groups.get(loader) ?? []), `tests/${name}.test.mjs`]);
}

const failedGroups = [];
for (const [loader, files] of groups) {
  console.log(`\n# loader ${loader} (${files.length} suite(s))`);
  const result = spawnSync(
    process.execPath,
    ["--experimental-strip-types", "--experimental-loader", loader, "--test", ...files],
    { stdio: "inherit" },
  );
  if (result.status !== 0) failedGroups.push(loader);
}

if (failedGroups.length) {
  console.error(`\nrun-tests: failures with ${failedGroups.join(", ")}`);
  process.exit(1);
}
console.log(`\nrun-tests: ${suites.length} suite(s) passed`);
