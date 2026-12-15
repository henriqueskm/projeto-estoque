import { revalidatePath } from "next/cache";
import { confirmAssistantMinimumStock } from "@/lib/assistant-minimum-stock";
import { handleMinimumStockPost } from "@/lib/ai/minimum-stock-action-http";

export async function POST(request: Request) {
  return handleMinimumStockPost(request, {
    confirm: confirmAssistantMinimumStock,
    revalidate: () => {
      ["/", "/estoque"].forEach((path) => revalidatePath(path));
    },
  });
}
