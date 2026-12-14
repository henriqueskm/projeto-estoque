import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

test("pull only starts with one finger at the top and keeps the page still while pulling", () => {
  const hook = read("components/use-pull-to-start-over.ts");
  assert.match(hook, /event\.touches\.length === 1 && callbacksRef\.current\.canStart\(event\)/);
  assert.match(hook, /addEventListener\("touchmove", move, \{ passive: false \}\)/);
  assert.match(hook, /if \(event\.cancelable\) event\.preventDefault\(\)/);
  assert.match(hook, /currentDistance >= pullToStartOverThreshold/);
  assert.match(hook, /removeEventListener\("touchend", end\)/);
  assert.match(hook, /canStart: \(\) => \(containerRef\.current\?\.scrollTop \?\? 1\) <= 0/);
});

test("Assistant home starts a new conversation from the pull, never while busy", () => {
  const home = read("components/assistant-home.tsx");
  assert.match(home, /usePullToStartOver\(conversationRef, \{/);
  assert.match(home, /!isInteractionLocked &&\s*!isNewConversationDialogOpen &&\s*!isCameraCaptureOpen/);
  const handler = home.slice(home.indexOf("function startOverFromPull()"), home.indexOf("function handleInternalNavigation("));
  assert.match(handler, /if \(!isHydrated \|\| isInteractionLocked\) \{\s*return;/);
  assert.match(handler, /resetConversation\(\);\s*router\.refresh\(\);/);
  assert.doesNotMatch(handler, /focus\(\)/);
  assert.match(home, /Solte para começar nova conversa/);
  assert.match(home, /Puxe para começar nova conversa/);
});

test("other screens refresh on pull; the Assistant keeps its own gesture", () => {
  const layout = read("app/(authenticated)/layout.tsx");
  assert.match(layout, /<PagePullToRefresh \/>/);
  const page = read("components/page-pull-to-refresh.tsx");
  assert.match(page, /enabled: pathname !== "\/" && !isRefreshing/);
  assert.match(page, /startRefresh\(\(\) => router\.refresh\(\)\)/);
  assert.match(page, /window\.scrollY <= 0/);
  assert.match(page, /document\.documentElement\.style\.overflow !== "hidden"/);
  assert.match(page, /\[role="dialog"\]/);
  assert.match(page, /element\.scrollTop > 0/);
  for (const label of ["Puxe para atualizar", "Solte para atualizar", "Atualizando…"]) assert.ok(page.includes(label), label);
});

test("order confirmation is a small top notice on phones and hides itself", () => {
  const orders = read("app/(authenticated)/pedidos/orders-workspace.tsx");
  assert.equal((orders.match(/<OrderFeedbackToast/g) ?? []).length, 2);
  assert.match(orders, /fixed top-\[calc\(max\(0\.5rem,env\(safe-area-inset-top\)\)\+3\.75rem\)\]/);
  assert.match(orders, /lg:top-auto lg:right-5 lg:bottom-\[/);
  assert.match(orders, /line-clamp-2/);
  assert.match(orders, /window\.setTimeout\(\s*\(\) => onCloseRef\.current\(\),\s*orderFeedbackDurationMs/);
  assert.doesNotMatch(orders, /fixed right-3 bottom-\[calc\(1rem\+env\(safe-area-inset-bottom\)\)\] left-3 z-\[120\]/);
});
