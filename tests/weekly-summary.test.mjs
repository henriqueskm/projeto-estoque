import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";
import { createStatisticsRange } from "../lib/statistics-calculations.ts";
import { buildWeeklySummaryNotification, weeklySummaryReference } from "../lib/weekly-summary.ts";
import { dispatchWeeklySummaryPush, handleWeeklySummaryCron } from "../lib/weekly-summary-push.ts";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");

function statistics(overrides = {}) {
  return {
    totals: { inbound: 30, outbound: 42, assembled: 0, disassembled: 0 },
    comparisons: {
      inbound: { current: 30, previous: 30, direction: "STABLE", percentage: 0 },
      outbound: { current: 42, previous: 35, direction: "UP", percentage: 20 },
    },
    highlights: {
      configuration: { id: "c", aliases: ["2A"], description: "", servoCode: "2", installationKitCode: "KT-18", quantity: 8 },
      looseServo: { id: "s", code: "5", description: "", quantity: 3 },
      looseInstallationKit: null, repairKit: { id: "r", code: "R-10", description: "", quantity: 11 }, loosePart: null,
      withoutMovementTotal: 0,
    },
    currentStock: { lowStockItems: 5, outOfStockItems: 2 },
    ...overrides,
  };
}

test("resumo semanal cobre a última semana completa de segunda a domingo (horário de Brasília)", () => {
  const monday = weeklySummaryReference(new Date("2026-12-14T11:00:00Z"));
  assert.equal(monday.weekStart, "2026-12-07");
  assert.equal(monday.statisticsNow.toISOString(), "2026-12-14T02:59:59.999Z");
  const range = createStatisticsRange(7, monday.statisticsNow);
  assert.equal(range.currentStart.toISOString(), "2026-12-07T03:00:00.000Z");
  assert.equal(range.currentEndExclusive.toISOString(), "2026-12-14T03:00:00.000Z");

  // Domingo 23h em Brasília ainda é a semana anterior.
  assert.equal(weeklySummaryReference(new Date("2026-12-14T02:00:00Z")).weekStart, "2026-11-30");
  assert.equal(weeklySummaryReference(new Date("2026-12-20T12:00:00Z")).weekStart, "2026-12-07");
});

test("texto do resumo: saídas com comparação, entradas, o que mais saiu e estoque", () => {
  const { title, body } = buildWeeklySummaryNotification(statistics());
  assert.equal(title, "Resumo da semana 📊");
  assert.equal(body,
    "Saídas: 42 unidades (+20% sobre a semana anterior). Entradas: 30 unidades. Mais saiu: Cód. R-10 (11). Estoque: 5 baixos e 2 zerados.");

  const quiet = buildWeeklySummaryNotification(statistics({
    totals: { inbound: 1, outbound: 0, assembled: 0, disassembled: 0 },
    comparisons: { inbound: {}, outbound: { current: 0, previous: 0, direction: "STABLE", percentage: null } },
    highlights: { configuration: null, looseServo: null, looseInstallationKit: null, repairKit: null, loosePart: null },
    currentStock: { lowStockItems: 0, outOfStockItems: 1 },
  }));
  assert.equal(quiet.body, "Saídas: 0 unidades. Entradas: 1 unidade. Estoque: 0 baixos e 1 zerado.");
  assert.ok(Array.from(quiet.body).length <= 300);
});

function fakeAdmin({ claimError = null, subscriptions = [], statsError = false } = {}) {
  const writes = [];
  const client = {
    from(table) {
      const state = { table, op: "select", payload: null, filters: [] };
      const builder = {
        insert(payload) {
          writes.push({ table, op: "insert", payload });
          return Promise.resolve({ error: table === "weekly_summary_pushes" ? claimError : null });
        },
        update(payload) { state.op = "update"; state.payload = payload; writes.push(state); return builder; },
        select() { return builder; },
        eq(column, value) { state.filters.push([column, value]); return builder; },
        in(column, value) { state.filters.push([column, value]); return builder; },
        order() { return builder; },
        range() { return Promise.resolve({ data: subscriptions, error: null }); },
        then(resolve) { resolve({ error: null }); },
      };
      return builder;
    },
  };
  return {
    writes,
    dependencies: {
      adminClient: client,
      now: new Date("2026-12-14T11:00:00Z"),
      loadStatistics: async (now) => statsError
        ? { data: null, error: "x" }
        : (assert.equal(now.toISOString(), "2026-12-14T02:59:59.999Z"), { data: statistics(), error: null }),
    },
  };
}

test("envio: reserva a semana, manda para as inscrições ativas e desativa aparelhos inválidos", async () => {
  const subscriptions = [
    { id: "sub-1", firebase_installation_id: "fid-1" },
    { id: "sub-2", firebase_installation_id: "fid-2" },
  ];
  const { writes, dependencies } = fakeAdmin({ subscriptions });
  const sent = [];
  const result = await dispatchWeeklySummaryPush({
    ...dependencies,
    sendEachForMulticast: async (message) => {
      sent.push(message);
      return { responses: [{ success: true }, { success: false, error: { code: "messaging/registration-token-not-registered" } }] };
    },
  });
  assert.equal(result, "sent");
  assert.deepEqual(writes[0], { table: "weekly_summary_pushes", op: "insert", payload: { week_start: "2026-12-07", status: "SENDING" } });
  assert.deepEqual(sent[0].fids, ["fid-1", "fid-2"]);
  assert.equal(sent[0].data.type, "WEEKLY_SUMMARY");
  assert.equal(sent[0].data.url, "/estatisticas");
  assert.equal(sent[0].data.weekStart, "2026-12-07");
  const disabled = writes.find((write) => write.table === "push_subscriptions");
  assert.equal(disabled.payload.enabled, false);
  assert.deepEqual(disabled.filters, [["id", ["sub-2"]]]);
  const completed = writes.find((write) => write.table === "weekly_summary_pushes" && write.op === "update");
  assert.equal(completed.payload.status, "SENT");
  assert.equal(completed.payload.recipient_count, 2);
  assert.equal(completed.payload.delivered_count, 1);
});

test("envio: semana já enviada não repete; sem inscrições e erro de estatística são registrados", async () => {
  let calls = 0;
  const sender = async () => { calls += 1; return { responses: [] }; };
  const repeated = fakeAdmin({ claimError: { code: "23505" } });
  assert.equal(await dispatchWeeklySummaryPush({ ...repeated.dependencies, sendEachForMulticast: sender }), "already_sent");

  const empty = fakeAdmin({ subscriptions: [] });
  assert.equal(await dispatchWeeklySummaryPush({ ...empty.dependencies, sendEachForMulticast: sender }), "no_recipients");
  assert.equal(empty.writes.at(-1).payload.status, "NO_RECIPIENTS");

  const broken = fakeAdmin({ statsError: true, subscriptions: [{ id: "s", firebase_installation_id: "f" }] });
  assert.equal(await dispatchWeeklySummaryPush({ ...broken.dependencies, sendEachForMulticast: sender }), "failed");
  assert.equal(broken.writes.at(-1).payload.last_error_code, "STATISTICS_FAILED");
  assert.equal(calls, 0);
});

test("rota agendada exige o segredo do cron", async () => {
  const request = (authorization) => new Request("https://nk.example/api/cron/weekly-summary",
    { headers: authorization ? { authorization } : {} });
  let calls = 0;
  const dispatch = async () => { calls += 1; return "sent"; };
  assert.equal((await handleWeeklySummaryCron(request("Bearer segredo"), undefined, dispatch)).status, 503);
  assert.equal((await handleWeeklySummaryCron(request(null), "segredo", dispatch)).status, 401);
  assert.equal((await handleWeeklySummaryCron(request("Bearer errado"), "segredo", dispatch)).status, 401);
  assert.equal(calls, 0);
  const ok = await handleWeeklySummaryCron(request("Bearer segredo"), "segredo", dispatch);
  assert.equal(ok.status, 200);
  assert.deepEqual(await ok.json(), { result: "sent" });
  assert.equal((await handleWeeklySummaryCron(request("Bearer segredo"), "segredo", async () => "failed")).status, 500);
});

function loadServiceWorker() {
  const handlers = new Map();
  const notifications = [];
  const opened = [];
  const self = {
    location: { origin: "https://nk.example" },
    addEventListener(type, handler) { handlers.set(type, handler); },
    skipWaiting: async () => undefined,
    registration: { async showNotification(title, options) { notifications.push({ title, options }); } },
    clients: { claim: async () => undefined, matchAll: async () => [], async openWindow(url) { opened.push(url); } },
  };
  vm.runInNewContext(read("public/sw.js"), { self, URL, encodeURIComponent }, { filename: "sw.js" });
  return { handlers, notifications, opened };
}

test("service worker mostra o resumo e abre Estatísticas; rejeita dados estranhos", async () => {
  const worker = loadServiceWorker();
  const push = (data) => {
    let pending;
    worker.handlers.get("push")({ data: { json: () => ({ data }) }, waitUntil(promise) { pending = promise; } });
    return pending;
  };
  await push({ type: "WEEKLY_SUMMARY", weekStart: "2026-12-07", title: "Resumo da semana 📊", body: "Saídas: 4 unidades.", url: "/estatisticas" });
  assert.equal(worker.notifications.length, 1);
  assert.equal(worker.notifications[0].title, "Resumo da semana 📊");
  assert.equal(worker.notifications[0].options.tag, "weekly-summary:2026-12-07");
  assert.equal(worker.notifications[0].options.data.url, "/estatisticas");

  await push({ type: "WEEKLY_SUMMARY", weekStart: "2026-12-07", title: "x", body: "y", url: "https://mal.example/" });
  await push({ type: "WEEKLY_SUMMARY", weekStart: "ontem", title: "x", body: "y" });
  await push({ type: "WEEKLY_SUMMARY", weekStart: "2026-12-07", title: "<b>x</b>", body: "y" });
  assert.equal(worker.notifications.length, 1);

  let clickPending;
  worker.handlers.get("notificationclick")({
    notification: { close() {}, data: worker.notifications[0].options.data },
    waitUntil(promise) { clickPending = promise; },
  });
  await clickPending;
  assert.deepEqual(worker.opened, ["/estatisticas"]);
});

test("agendamento, rota pública só com segredo e migration fechada ao app", () => {
  const vercel = JSON.parse(read("vercel.json"));
  assert.deepEqual(vercel.crons, [{ path: "/api/cron/weekly-summary", schedule: "0 11 * * 1" }]);
  assert.match(read("lib/supabase/proxy.ts"), /pathname === "\/api\/cron\/weekly-summary"/);
  const migration = read("supabase/migrations/20261215120000_weekly_summary_pushes.sql");
  assert.match(migration, /week_start date primary key/);
  assert.match(migration, /enable row level security/);
  assert.match(migration, /revoke all on table public\.weekly_summary_pushes from public, anon, authenticated/);
  assert.doesNotMatch(migration, /create policy/i);
});
