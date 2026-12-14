import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  classifySignInError,
  signInFailureMessages,
  signInRetryDelayMs,
  signInWithPasswordOrExplain,
} from "../lib/auth-password-sign-in.ts";

const user = { id: "user-1" };
const ok = { data: { user }, error: null };
const fail = (error) => ({ data: { user: null }, error });

function sequence(...responses) {
  const calls = [];
  return {
    calls,
    signIn: async () => {
      const next = responses[Math.min(calls.length, responses.length - 1)];
      calls.push(next);
      if (next instanceof Error) throw next;
      return next;
    },
  };
}

const waits = [];
const wait = async (ms) => { waits.push(ms); };

test("classifica senha errada, limite de tentativas e servidor indisponível", () => {
  assert.equal(classifySignInError({ status: 400, code: "invalid_credentials" }), "INVALID_CREDENTIALS");
  assert.equal(classifySignInError({ status: 400 }), "INVALID_CREDENTIALS");
  assert.equal(classifySignInError({ status: 400, code: "email_not_confirmed" }), "INVALID_CREDENTIALS");
  assert.equal(classifySignInError({ status: 429, code: "over_request_rate_limit" }), "RATE_LIMITED");
  assert.equal(classifySignInError({ name: "AuthRetryableFetchError", status: 0 }), "UNAVAILABLE");
  assert.equal(classifySignInError({ status: 500, code: "unexpected_failure" }), "UNAVAILABLE");
  assert.equal(classifySignInError({ status: 504, code: "request_timeout" }), "UNAVAILABLE");
  assert.equal(classifySignInError({ status: undefined }), "UNAVAILABLE");
});

test("senha errada responde na hora, sem nova tentativa", async () => {
  waits.length = 0;
  const { calls, signIn } = sequence(fail({ status: 400, code: "invalid_credentials" }));
  assert.deepEqual(await signInWithPasswordOrExplain(signIn, { wait }), { ok: false, reason: "INVALID_CREDENTIALS" });
  assert.equal(calls.length, 1);
  assert.deepEqual(waits, []);
});

test("servidor reiniciando: tenta de novo uma vez e entra", async () => {
  waits.length = 0;
  const { calls, signIn } = sequence(fail({ status: 503 }), ok);
  assert.deepEqual(await signInWithPasswordOrExplain(signIn, { wait }), { ok: true, user });
  assert.equal(calls.length, 2);
  assert.deepEqual(waits, [signInRetryDelayMs]);
});

test("servidor fora nas duas tentativas nunca vira senha errada", async () => {
  const { calls, signIn } = sequence(fail({ name: "AuthRetryableFetchError", status: 0 }));
  const result = await signInWithPasswordOrExplain(signIn, { wait });
  assert.deepEqual(result, { ok: false, reason: "UNAVAILABLE" });
  assert.equal(calls.length, 2);
  assert.doesNotMatch(signInFailureMessages[result.reason], /senha/i);
});

test("queda de rede (exceção) também é indisponível", async () => {
  const { signIn } = sequence(new Error("fetch failed"), new Error("fetch failed"));
  assert.deepEqual(await signInWithPasswordOrExplain(signIn, { wait }), { ok: false, reason: "UNAVAILABLE" });
});

test("limite de tentativas não repete a chamada", async () => {
  const { calls, signIn } = sequence(fail({ status: 429, code: "over_request_rate_limit" }));
  assert.deepEqual(await signInWithPasswordOrExplain(signIn, { wait }), { ok: false, reason: "RATE_LIMITED" });
  assert.equal(calls.length, 1);
});

test("login do app e do Portal Safisa usam a mesma classificação", () => {
  for (const path of ["app/auth/actions.ts", "app/safisa/actions.ts"]) {
    const source = readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
    assert.match(source, /signInWithPasswordOrExplain\(\(\) =>\s*supabase\.auth\.signInWithPassword\(\{ email, password \}\)/);
    assert.doesNotMatch(source, /if \(error \|\| !data\.user\)/);
  }
});
