import { createHmac, timingSafeEqual } from "node:crypto";

export const minimumStockProposalLifetimeSeconds = 10 * 60;
export const minimumStockProposalMaxLines = 30;
const tokenVersion = 1 as const;
const maximumTokenLength = 4096;
const maximumInteger = 2_147_483_647;
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

// kind ITEM: targetId = items.id. kind CONFIGURATION: targetId =
// commercial_configurations.id and codeId = the commercial code used to show it.
export type MinimumStockProposalLine = {
  kind: "ITEM" | "CONFIGURATION";
  targetId: string;
  codeId: string;
  minimumStock: number;
};

export type MinimumStockProposalPayload = {
  version: typeof tokenVersion;
  action: "minimum_stock";
  userId: string;
  lines: MinimumStockProposalLine[];
  issuedAt: number;
  expiresAt: number;
};

type VerificationResult =
  | { ok: true; payload: MinimumStockProposalPayload }
  | { ok: false; reason: "expired"; payload: MinimumStockProposalPayload }
  | { ok: false; reason: "configuration" | "invalid" | "user_mismatch" };

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function parseLine(value: unknown): MinimumStockProposalLine | null {
  if (!isRecord(value) || Object.keys(value).length !== 4 ||
    (value.kind !== "ITEM" && value.kind !== "CONFIGURATION") ||
    typeof value.targetId !== "string" || !uuidPattern.test(value.targetId) ||
    typeof value.codeId !== "string" || !uuidPattern.test(value.codeId) ||
    (value.kind === "ITEM" && value.codeId.toLowerCase() !== value.targetId.toLowerCase()) ||
    typeof value.minimumStock !== "number" || !Number.isSafeInteger(value.minimumStock) ||
    value.minimumStock < 0 || value.minimumStock > maximumInteger) return null;
  return { kind: value.kind, targetId: value.targetId.toLowerCase(), codeId: value.codeId.toLowerCase(),
    minimumStock: value.minimumStock };
}

function parsePayload(value: unknown): MinimumStockProposalPayload | null {
  if (!isRecord(value)) return null;
  const keys = ["version", "action", "userId", "lines", "issuedAt", "expiresAt"];
  if (Object.keys(value).length !== keys.length || Object.keys(value).some((key) => !keys.includes(key)) ||
    value.version !== tokenVersion || value.action !== "minimum_stock" ||
    typeof value.userId !== "string" || !uuidPattern.test(value.userId) ||
    !Array.isArray(value.lines) || !value.lines.length || value.lines.length > minimumStockProposalMaxLines ||
    typeof value.issuedAt !== "number" || !Number.isSafeInteger(value.issuedAt) || value.issuedAt <= 0 ||
    typeof value.expiresAt !== "number" || !Number.isSafeInteger(value.expiresAt) ||
    value.expiresAt <= value.issuedAt || value.expiresAt - value.issuedAt > minimumStockProposalLifetimeSeconds) return null;
  const lines = value.lines.map(parseLine);
  if (lines.some((line) => !line)) return null;
  const keysSeen = new Set((lines as MinimumStockProposalLine[]).map((line) => `${line.kind}:${line.targetId}`));
  if (keysSeen.size !== lines.length) return null;
  return { version: tokenVersion, action: "minimum_stock", userId: value.userId.toLowerCase(),
    lines: lines as MinimumStockProposalLine[], issuedAt: value.issuedAt, expiresAt: value.expiresAt };
}

function signature(payload: string, secret: string) {
  return createHmac("sha256", secret).update(payload, "utf8").digest();
}

export function createMinimumStockProposalToken(
  input: { userId: string; lines: MinimumStockProposalLine[] },
  secret: string,
  now = new Date(),
) {
  if (secret.trim().length < 32) return null;
  const issuedAt = Math.floor(now.getTime() / 1000);
  const payload = parsePayload({ version: tokenVersion, action: "minimum_stock", userId: input.userId,
    lines: input.lines, issuedAt, expiresAt: issuedAt + minimumStockProposalLifetimeSeconds });
  if (!payload) return null;
  const encoded = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const token = `${encoded}.${signature(encoded, secret).toString("base64url")}`;
  return token.length > maximumTokenLength ? null : { payload, token };
}

export function verifyMinimumStockProposalToken(token: string, secret: string, userId: string, now = new Date()): VerificationResult {
  if (secret.trim().length < 32) return { ok: false, reason: "configuration" };
  if (!token || token.length > maximumTokenLength || !uuidPattern.test(userId)) return { ok: false, reason: "invalid" };
  const parts = token.split(".");
  if (parts.length !== 2 || !parts.every((part) => /^[A-Za-z0-9_-]+$/.test(part))) return { ok: false, reason: "invalid" };
  const expected = signature(parts[0], secret);
  const supplied = Buffer.from(parts[1], "base64url");
  if (expected.length !== supplied.length || !timingSafeEqual(expected, supplied)) return { ok: false, reason: "invalid" };
  let decoded: unknown;
  try { decoded = JSON.parse(Buffer.from(parts[0], "base64url").toString("utf8")); }
  catch { return { ok: false, reason: "invalid" }; }
  const payload = parsePayload(decoded);
  if (!payload) return { ok: false, reason: "invalid" };
  if (payload.userId !== userId.toLowerCase()) return { ok: false, reason: "user_mismatch" };
  const seconds = Math.floor(now.getTime() / 1000);
  if (payload.expiresAt < seconds || payload.issuedAt > seconds + 60) return { ok: false, reason: "expired", payload };
  return { ok: true, payload };
}
