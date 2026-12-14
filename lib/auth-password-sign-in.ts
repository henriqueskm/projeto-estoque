/**
 * Password sign-in that tells a wrong password apart from an unavailable
 * Supabase Auth service, so people are never told their correct password is
 * wrong while the server is starting, overloaded or unreachable.
 */

export type SignInFailureReason =
  | "INVALID_CREDENTIALS"
  | "RATE_LIMITED"
  | "UNAVAILABLE";

type SignInErrorLike = {
  name?: string;
  status?: number;
  code?: string;
} | null;

type SignInResponse<User> = {
  data: { user: User | null };
  error: SignInErrorLike;
};

export type PasswordSignInResult<User> =
  | { ok: true; user: User }
  | { ok: false; reason: SignInFailureReason };

const credentialCodes = new Set([
  "invalid_credentials",
  "email_not_confirmed",
  "user_banned",
  "user_not_found",
  "validation_failed",
]);

export const signInRetryDelayMs = 1_500;

export const signInFailureMessages: Record<SignInFailureReason, string> = {
  INVALID_CREDENTIALS: "Email ou senha inválidos.",
  RATE_LIMITED: "Muitas tentativas seguidas. Aguarde um minuto e tente novamente.",
  UNAVAILABLE:
    "Não foi possível conectar ao servidor agora. Tente novamente em instantes.",
};

export function classifySignInError(error: SignInErrorLike): SignInFailureReason {
  if (!error) return "UNAVAILABLE";
  if (error.code && credentialCodes.has(error.code)) return "INVALID_CREDENTIALS";
  if (error.code === "over_request_rate_limit" || error.status === 429) {
    return "RATE_LIMITED";
  }
  // Older servers answer a wrong password with a bare 400.
  if (!error.code && error.status === 400) return "INVALID_CREDENTIALS";
  // Network failures (status 0/undefined), timeouts and 5xx are the server's fault.
  return "UNAVAILABLE";
}

export async function signInWithPasswordOrExplain<User>(
  signIn: () => Promise<SignInResponse<User>>,
  {
    wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)),
  }: { wait?: (ms: number) => Promise<void> } = {},
): Promise<PasswordSignInResult<User>> {
  let lastReason: SignInFailureReason = "UNAVAILABLE";

  // One retry only when the service itself failed: a waking or restarting
  // Auth server usually answers on the second try.
  for (let attempt = 0; attempt < 2; attempt += 1) {
    if (attempt > 0) await wait(signInRetryDelayMs);

    let response: SignInResponse<User>;
    try {
      response = await signIn();
    } catch {
      lastReason = "UNAVAILABLE";
      continue;
    }

    if (!response.error && response.data.user) {
      return { ok: true, user: response.data.user };
    }

    lastReason = classifySignInError(response.error);
    if (lastReason !== "UNAVAILABLE") break;
  }

  return { ok: false, reason: lastReason };
}
