import { NextResponse } from "next/server";
import {
  assistantMessageMaxLength,
  assistantRequestMaxCharacters,
  parseAssistantServoModelInventoryAction,
  parseAssistantStockEntrySelection,
  parseAssistantStockOutputSelection,
  parseAssistantConfigurationAssemblySelection,
  parseAssistantConfigurationDisassemblySelection,
  type AssistantChatError,
  type AssistantChatSuccess,
} from "@/lib/assistant-types";
import {
  addAssistantConversationalCopy,
  deriveAssistantConversationContext,
  emptyAssistantConversationContext,
  parseAssistantConversationContext,
  parseAssistantRecentConversation,
} from "@/lib/assistant-conversation";
import {
  answerAssistantQuestion,
  AssistantServiceError,
  type AssistantQuestionDependencies,
} from "@/lib/ai/assistant";
import {
  assistantChatStreamContentType,
  encodeAssistantChatStreamEvent,
  type AssistantChatStreamEvent,
} from "@/lib/assistant-chat-stream";
import { createClient } from "@/lib/supabase/server";

// The read-only agent may consult several tools before answering.
export const maxDuration = 60;

type AuthenticationResult =
  | {
      userId: string;
      firstName: string | null;
      profileName: string | null;
      error: null;
    }
  | {
      userId: null;
      firstName: null;
      profileName: null;
      error: NextResponse<AssistantChatError>;
    };

function errorResponse(error: string, status: number) {
  return NextResponse.json<AssistantChatError>({ error }, { status });
}

async function authenticateRequest(): Promise<AuthenticationResult> {
  const supabase = await createClient();
  const { data: claimsData, error: claimsError } =
    await supabase.auth.getClaims();
  const userId = claimsData?.claims?.sub;

  if (claimsError || !userId) {
    return {
      userId: null,
      firstName: null,
      profileName: null,
      error: errorResponse("Sua sessão expirou. Entre novamente.", 401),
    };
  }

  const { data: profile, error: profileError } = await supabase
    .from("profiles")
    .select("name")
    .eq("id", userId)
    .eq("is_active", true)
    .maybeSingle();

  if (profileError) {
    return {
      userId: null,
      firstName: null,
      profileName: null,
      error: errorResponse(
        "Não foi possível validar seu acesso agora. Tente novamente.",
        503,
      ),
    };
  }

  if (!profile) {
    return {
      userId: null,
      firstName: null,
      profileName: null,
      error: errorResponse("Seu perfil não está ativo.", 403),
    };
  }

  const registeredName =
    typeof profile.name === "string" ? profile.name.trim() : "";
  const firstName = registeredName.split(/\s+/).filter(Boolean)[0] ?? null;
  const safeFirstName =
    firstName &&
    firstName.length <= 80 &&
    /^[\p{L}\p{M}'’-]+$/u.test(firstName)
      ? firstName
      : null;

  return {
    userId,
    firstName: safeFirstName,
    profileName: registeredName || null,
    error: null,
  };
}

function serviceErrorResponse(error: AssistantServiceError) {
  const { message, status } = serviceErrorDetails(error);
  return errorResponse(message, status);
}

function serviceErrorDetails(error: AssistantServiceError): { message: string; status: number } {
  switch (error.code) {
    case "CONFIGURATION":
      return {
        message:
          "O Assistente IA ainda não está configurado. Procure o administrador.",
        status: 503,
      };
    case "RATE_LIMIT":
      return {
        message:
          "O Assistente atingiu temporariamente o limite de uso. Aguarde alguns instantes e tente novamente.",
        status: 429,
      };
    case "TIMEOUT":
      return {
        message:
          "A consulta demorou mais que o esperado. Tente novamente.",
        status: 504,
      };
    case "TOOL":
      return {
        message:
          "Não foi possível concluir a consulta agora. Tente reformular a pergunta.",
        status: 502,
      };
    case "EMPTY_RESPONSE":
    case "UNAVAILABLE":
    case "UPSTREAM":
      return {
        message:
          "O Assistente IA está indisponível no momento. Tente novamente.",
        status: error.code === "UNAVAILABLE" ? 503 : 502,
      };
  }
}

export async function POST(request: Request) {
  const authentication = await authenticateRequest();

  if (authentication.error) {
    return authentication.error;
  }

  const contentLength = Number(request.headers.get("content-length"));

  if (
    Number.isFinite(contentLength) &&
    contentLength > assistantRequestMaxCharacters * 4
  ) {
    return errorResponse("A mensagem enviada é muito longa.", 400);
  }

  let rawBody: string;
  let body: unknown;

  try {
    rawBody = await request.text();

    if (rawBody.length > assistantRequestMaxCharacters) {
      return errorResponse("A mensagem enviada é muito longa.", 400);
    }

    body = JSON.parse(rawBody);
  } catch {
    return errorResponse("Envie uma mensagem válida.", 400);
  }

  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return errorResponse("Envie uma mensagem válida.", 400);
  }

  const bodyRecord = body as Record<string, unknown>;
  const bodyKeys = Object.keys(bodyRecord);
  const message =
    typeof bodyRecord.message === "string" ? bodyRecord.message.trim() : "";
  const rawRecentConversation = bodyRecord.recentConversation;
  const rawConversationContext = bodyRecord.conversationContext;
  const rawSelectedSupplierOrderItemId =
    bodyRecord.selectedSupplierOrderItemId;
  const rawInventoryAction = bodyRecord.inventoryAction;
  const rawStockEntrySelection = bodyRecord.stockEntrySelection;
  const rawStockOutputSelection = bodyRecord.stockOutputSelection;
  const rawConfigurationAssemblySelection = bodyRecord.configurationAssemblySelection;
  const rawConfigurationDisassemblySelection = bodyRecord.configurationDisassemblySelection;

  if (
    bodyKeys.some(
      (key) =>
        key !== "message" &&
        key !== "recentConversation" &&
        key !== "conversationContext" &&
        key !== "selectedSupplierOrderItemId" &&
        key !== "inventoryAction" &&
        key !== "stockEntrySelection" &&
        key !== "stockOutputSelection" &&
        key !== "configurationAssemblySelection" &&
        key !== "configurationDisassemblySelection",
    ) ||
    !bodyKeys.includes("message")
  ) {
    return errorResponse("Envie uma mensagem válida.", 400);
  }

  if (!message || message.length > assistantMessageMaxLength) {
    return errorResponse(
      `A mensagem deve ter entre 1 e ${assistantMessageMaxLength} caracteres.`,
      400,
    );
  }

  const recentConversation =
    rawRecentConversation === undefined
      ? []
      : parseAssistantRecentConversation(rawRecentConversation);
  const conversationContext =
    rawConversationContext === undefined
      ? emptyAssistantConversationContext()
      : parseAssistantConversationContext(rawConversationContext);

  if (!recentConversation || !conversationContext) {
    return errorResponse("O contexto da conversa não é válido.", 400);
  }
  const normalizedSelectedSupplierOrderItemId =
    typeof rawSelectedSupplierOrderItemId === "string"
      ? rawSelectedSupplierOrderItemId.trim()
      : "";
  const selectedSupplierOrderItemId =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      normalizedSelectedSupplierOrderItemId,
    )
      ? normalizedSelectedSupplierOrderItemId
      : null;
  const inventoryAction =
    rawInventoryAction === undefined
      ? null
      : parseAssistantServoModelInventoryAction(rawInventoryAction);
  const stockEntrySelection =
    rawStockEntrySelection === undefined
      ? null
      : parseAssistantStockEntrySelection(rawStockEntrySelection);
  const stockOutputSelection =
    rawStockOutputSelection === undefined
      ? null
      : parseAssistantStockOutputSelection(rawStockOutputSelection);
  const configurationAssemblySelection =
    rawConfigurationAssemblySelection === undefined
      ? null
      : parseAssistantConfigurationAssemblySelection(rawConfigurationAssemblySelection);
  const configurationDisassemblySelection =
    rawConfigurationDisassemblySelection === undefined
      ? null
      : parseAssistantConfigurationDisassemblySelection(rawConfigurationDisassemblySelection);

  if (rawInventoryAction !== undefined && !inventoryAction) {
    return errorResponse("A opção selecionada não é válida.", 400);
  }
  if (rawStockEntrySelection !== undefined && !stockEntrySelection) {
    return errorResponse("A opção de entrada selecionada não é válida.", 400);
  }
  if (rawStockOutputSelection !== undefined && !stockOutputSelection) {
    return errorResponse("A opção de saída selecionada não é válida.", 400);
  }
  if (rawConfigurationAssemblySelection !== undefined && !configurationAssemblySelection) {
    return errorResponse("A opção de montagem selecionada não é válida.", 400);
  }
  if (rawConfigurationDisassemblySelection !== undefined && !configurationDisassemblySelection) {
    return errorResponse("A opção de desmontagem selecionada não é válida.", 400);
  }

  const answer = (dependencies: AssistantQuestionDependencies = {}) =>
    answerAssistantQuestion(
      message,
      conversationContext.itemQuery,
      conversationContext.supplierOrderId,
      conversationContext.supplierOrderCatalogCode,
      authentication.firstName,
      authentication.userId,
      authentication.profileName,
      selectedSupplierOrderItemId,
      inventoryAction,
      stockEntrySelection,
      stockOutputSelection,
      configurationAssemblySelection,
      configurationDisassemblySelection,
      recentConversation,
      conversationContext,
      dependencies,
    ).then((result): AssistantChatSuccess => {
      const conversationalAnswer = addAssistantConversationalCopy(result);
      return {
        ...conversationalAnswer,
        conversationContext: deriveAssistantConversationContext(
          conversationContext,
          conversationalAnswer,
        ),
      };
    });

  // Clients that accept NDJSON get live steps and the answer text as it is
  // written; the last line is always the same final payload as the JSON path.
  if (request.headers.get("accept")?.includes(assistantChatStreamContentType)) {
    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        const send = (event: AssistantChatStreamEvent) => {
          try { controller.enqueue(encodeAssistantChatStreamEvent(event)); } catch { /* client left */ }
        };
        try {
          const result = await answer({
            agentProgress: (progress) => send(
              progress.kind === "TEXT_RESET"
                ? { type: "reset", label: progress.label }
                : { type: "step", label: progress.label },
            ),
            agentTextDelta: (text) => send({ type: "delta", text }),
          });
          send({ type: "result", status: 200, data: result });
        } catch (error) {
          const details = error instanceof AssistantServiceError
            ? serviceErrorDetails(error)
            : { message: "O Assistente IA está indisponível no momento. Tente novamente.", status: 502 };
          send({ type: "result", status: details.status, data: { error: details.message } });
        } finally {
          try { controller.close(); } catch { /* already closed */ }
        }
      },
    });
    return new Response(stream, {
      headers: {
        "Content-Type": `${assistantChatStreamContentType}; charset=utf-8`,
        "Cache-Control": "no-store, no-transform",
        "X-Accel-Buffering": "no",
      },
    });
  }

  try {
    return NextResponse.json<AssistantChatSuccess>(await answer());
  } catch (error) {
    if (error instanceof AssistantServiceError) {
      return serviceErrorResponse(error);
    }

    return errorResponse(
      "O Assistente IA está indisponível no momento. Tente novamente.",
      502,
    );
  }
}
