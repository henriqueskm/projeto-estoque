import { handleWeeklySummaryCron } from "@/lib/weekly-summary-push";

export const maxDuration = 60;

export async function GET(request: Request) {
  return handleWeeklySummaryCron(request, process.env.CRON_SECRET);
}
