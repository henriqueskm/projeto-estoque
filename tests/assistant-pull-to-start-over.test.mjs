import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

test("pull only starts at the top with one finger and keeps the page still while pulling", () => {
  const hook = read("components/use-pull-to-start-over.ts");
  assert.match(hook, /event\.touches\.length === 1 && container!\.scrollTop <= 0/);
  assert.match(hook, /addEventListener\("touchmove", handleTouchMove, \{ passive: false \}\)/);
  assert.match(hook, /if \(event\.cancelable\) event\.preventDefault\(\)/);
  assert.match(hook, /currentDistance >= pullToStartOverThreshold/);
  assert.match(hook, /removeEventListener\("touchend", handleTouchEnd\)/);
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
