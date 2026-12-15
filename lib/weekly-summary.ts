import type { StatisticsData } from "@/lib/statistics-types";

// Brazil has no daylight saving time since 2019, so São Paulo is UTC-3.
const saoPauloOffsetHours = 3;
const saoPauloDate = new Intl.DateTimeFormat("en-CA", {
  timeZone: "America/Sao_Paulo",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

export const weeklySummaryUrl = "/estatisticas";

export type WeeklySummaryReference = {
  // Monday of the summarized week (São Paulo calendar), as YYYY-MM-DD.
  weekStart: string;
  // Last instant of the summarized Sunday, used as "now" by the 7-day statistics.
  statisticsNow: Date;
};

// The summary always covers the last complete Monday–Sunday week before `now`.
export function weeklySummaryReference(now: Date): WeeklySummaryReference {
  const [year, month, day] = saoPauloDate.format(now).split("-").map(Number);
  const daysSinceMonday = (new Date(Date.UTC(year, month - 1, day)).getUTCDay() + 6) % 7;
  const currentMonday = Date.UTC(year, month - 1, day - daysSinceMonday);
  const previousMonday = new Date(currentMonday - 7 * 86_400_000);
  return {
    weekStart: previousMonday.toISOString().slice(0, 10),
    statisticsNow: new Date(currentMonday + saoPauloOffsetHours * 3_600_000 - 1),
  };
}

function units(quantity: number) {
  return `${quantity} ${quantity === 1 ? "unidade" : "unidades"}`;
}

function comparisonText(data: StatisticsData) {
  const { direction, percentage } = data.comparisons.outbound;
  if (percentage === null || direction === "STABLE") return "";
  const rounded = Math.round(Math.abs(percentage));
  if (rounded === 0) return "";
  return ` (${direction === "UP" ? "+" : "−"}${rounded}% sobre a semana anterior)`;
}

function topOutput(data: StatisticsData) {
  const { configuration, looseServo, looseInstallationKit, repairKit, loosePart } = data.highlights;
  const candidates = [
    configuration ? { code: configuration.aliases[0] ?? configuration.servoCode, quantity: configuration.quantity } : null,
    ...[looseServo, looseInstallationKit, repairKit, loosePart].map((item) =>
      item ? { code: item.code, quantity: item.quantity } : null),
  ].filter((entry): entry is { code: string; quantity: number } => Boolean(entry && entry.code && entry.quantity > 0));
  return candidates.sort((left, right) => right.quantity - left.quantity)[0] ?? null;
}

export function buildWeeklySummaryNotification(data: StatisticsData) {
  const parts = [
    `Saídas: ${units(data.totals.outbound)}${comparisonText(data)}.`,
    `Entradas: ${units(data.totals.inbound)}.`,
  ];
  const top = topOutput(data);
  if (top) parts.push(`Mais saiu: Cód. ${top.code} (${top.quantity}).`);
  const { lowStockItems, outOfStockItems } = data.currentStock;
  if (lowStockItems > 0 || outOfStockItems > 0) {
    parts.push(`Estoque: ${lowStockItems} baixo${lowStockItems === 1 ? "" : "s"} e ${outOfStockItems} zerado${outOfStockItems === 1 ? "" : "s"}.`);
  } else {
    parts.push("Nenhum item baixo ou zerado.");
  }
  return {
    title: "Resumo da semana 📊",
    body: Array.from(parts.join(" ").replace(/[<>\u0000-\u001f\u007f]/g, " ")).slice(0, 300).join(""),
  };
}
