import "server-only";

import { timingSafeEqual } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Messaging } from "firebase-admin/messaging";
import { getFirebaseAdminMessaging } from "@/lib/firebase-admin";
import { loadStatisticsData } from "@/lib/statistics-data";
import type { StatisticsDataResult } from "@/lib/statistics-types";
import { createAdminClient } from "@/lib/supabase/admin";
import { fetchAllSupabaseRows } from "@/lib/supabase-read-pagination";
import {
  buildWeeklySummaryNotification,
  weeklySummaryReference,
  weeklySummaryUrl,
} from "@/lib/weekly-summary";

const multicastLimit = 500;
const sendTimeoutMs = 8_000;

export type WeeklySummaryPushResult =
  | "sent"
  | "already_sent"
  | "no_recipients"
  | "not_configured"
  | "failed";

export type WeeklySummaryPushDependencies = {
  adminClient: SupabaseClient;
  sendEachForMulticast: Messaging["sendEachForMulticast"];
  loadStatistics: (now: Date, client: SupabaseClient) => Promise<StatisticsDataResult>;
  now?: Date;
  timeoutMs?: number;
};

type Subscription = { id: string; firebaseInstallationId: string };

function parseSubscriptions(value: unknown): Subscription[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry) => {
    const record = entry as Record<string, unknown> | null;
    return record && typeof record.id === "string" &&
      typeof record.firebase_installation_id === "string" &&
      record.firebase_installation_id.trim() &&
      record.firebase_installation_id.length <= 512 &&
      !/[\u0000-\u001f\u007f]/.test(record.firebase_installation_id)
      ? [{ id: record.id, firebaseInstallationId: record.firebase_installation_id }]
      : [];
  });
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("FCM_TIMEOUT")), timeoutMs);
    timer.unref?.();
  });
  return Promise.race([promise, timeout]).finally(() => timer && clearTimeout(timer));
}

async function complete(
  client: SupabaseClient,
  weekStart: string,
  status: "SENT" | "NO_RECIPIENTS" | "FAILED",
  counts: { recipients?: number; delivered?: number; errorCode?: string | null } = {},
) {
  await client
    .from("weekly_summary_pushes")
    .update({
      status,
      recipient_count: counts.recipients ?? 0,
      delivered_count: counts.delivered ?? 0,
      last_error_code: counts.errorCode ?? null,
      completed_at: new Date().toISOString(),
    })
    .eq("week_start", weekStart);
}

function defaultDependencies(): WeeklySummaryPushDependencies | null {
  const adminClient = createAdminClient();
  const messaging = getFirebaseAdminMessaging();
  if (!adminClient || !messaging) return null;
  return {
    adminClient,
    sendEachForMulticast: messaging.sendEachForMulticast.bind(messaging),
    loadStatistics: (now, client) =>
      loadStatisticsData(7, now, client as unknown as Parameters<typeof loadStatisticsData>[2]),
  };
}

// Sends one summary per week. The week row is claimed first, so a repeated
// cron call never notifies twice.
export async function dispatchWeeklySummaryPush(
  suppliedDependencies?: WeeklySummaryPushDependencies,
): Promise<WeeklySummaryPushResult> {
  const dependencies = suppliedDependencies ?? defaultDependencies();
  if (!dependencies) return "not_configured";
  const { adminClient, sendEachForMulticast, loadStatistics } = dependencies;
  const { weekStart, statisticsNow } = weeklySummaryReference(dependencies.now ?? new Date());

  try {
    const { error: claimError } = await adminClient
      .from("weekly_summary_pushes")
      .insert({ week_start: weekStart, status: "SENDING" });
    if (claimError) return claimError.code === "23505" ? "already_sent" : "failed";

    const statistics = await loadStatistics(statisticsNow, adminClient);
    if (!statistics.data) {
      await complete(adminClient, weekStart, "FAILED", { errorCode: "STATISTICS_FAILED" });
      return "failed";
    }
    const notification = buildWeeklySummaryNotification(statistics.data);

    const { data: subscriptionData, error: subscriptionError } =
      await fetchAllSupabaseRows<Record<string, unknown>>(
        (from, to) => adminClient
          .from("push_subscriptions")
          .select("id, firebase_installation_id, profiles!inner(is_active)")
          .eq("enabled", true)
          .eq("profiles.is_active", true)
          .order("id")
          .range(from, to),
        (row) => typeof row.id === "string" ? row.id : "",
      );
    if (subscriptionError) {
      await complete(adminClient, weekStart, "FAILED", { errorCode: "SUBSCRIPTION_READ_FAILED" });
      return "failed";
    }
    const subscriptions = parseSubscriptions(subscriptionData);
    if (subscriptions.length === 0) {
      await complete(adminClient, weekStart, "NO_RECIPIENTS");
      return "no_recipients";
    }

    let delivered = 0;
    const unregistered: string[] = [];
    for (let index = 0; index < subscriptions.length; index += multicastLimit) {
      const batch = subscriptions.slice(index, index + multicastLimit);
      try {
        const response = await withTimeout(sendEachForMulticast({
          fids: batch.map((subscription) => subscription.firebaseInstallationId),
          data: {
            type: "WEEKLY_SUMMARY",
            weekStart,
            title: notification.title,
            body: notification.body,
            url: weeklySummaryUrl,
          },
          webpush: { headers: { Urgency: "normal" } },
        }), dependencies.timeoutMs ?? sendTimeoutMs);
        response.responses.forEach((result, position) => {
          if (result.success) delivered += 1;
          else if (result.error?.code === "messaging/registration-token-not-registered") {
            unregistered.push(batch[position].id);
          }
        });
      } catch {
        // A failed batch only lowers the delivered count.
      }
    }

    if (unregistered.length) {
      await adminClient
        .from("push_subscriptions")
        .update({ enabled: false, updated_at: new Date().toISOString() })
        .in("id", unregistered);
    }
    await complete(adminClient, weekStart, delivered > 0 ? "SENT" : "FAILED", {
      recipients: subscriptions.length,
      delivered,
      errorCode: delivered > 0 ? null : "FCM_DELIVERY_FAILED",
    });
    return delivered > 0 ? "sent" : "failed";
  } catch {
    return "failed";
  }
}

function isAuthorizedCron(header: string | null, secret: string) {
  const expected = Buffer.from(`Bearer ${secret}`);
  const received = Buffer.from(header ?? "");
  return received.length === expected.length && timingSafeEqual(received, expected);
}

// Vercel Cron calls the route with "Authorization: Bearer <CRON_SECRET>".
export async function handleWeeklySummaryCron(
  request: Request,
  secret: string | undefined,
  dispatch: () => Promise<WeeklySummaryPushResult> = dispatchWeeklySummaryPush,
) {
  const headers = { "Cache-Control": "no-store" };
  if (!secret?.trim()) return Response.json({ error: "Não configurado." }, { status: 503, headers });
  if (!isAuthorizedCron(request.headers.get("authorization"), secret.trim())) {
    return Response.json({ error: "Não autorizado." }, { status: 401, headers });
  }
  const result = await dispatch();
  const status = result === "failed" ? 500 : result === "not_configured" ? 503 : 200;
  return Response.json({ result }, { status, headers });
}
