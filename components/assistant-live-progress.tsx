"use client";

import { AssistantMessageContent } from "@/components/assistant-message-content";

// Steps of the answer being prepared, like "Entendendo a pergunta" →
// "Consultando o estoque" → "Escrevendo a resposta". Finished steps get a
// check mark (text, not only color); the current one pulses.
export function AssistantLiveProgress({ steps, text }: { steps: string[]; text: string }) {
  const currentIndex = steps.length - 1;

  return (
    <div className="max-w-full rounded-2xl rounded-bl-md border border-violet-200 bg-violet-50 px-4 py-3 text-sm text-violet-900 shadow-sm">
      <ol className="grid gap-1" aria-label="Etapas da resposta">
        {steps.map((step, index) => {
          const isCurrent = index === currentIndex;
          return (
            <li key={`${index}-${step}`} className="flex items-center gap-2">
              <span
                aria-hidden="true"
                className={`flex size-4 shrink-0 items-center justify-center rounded-full text-[0.6rem] font-black ${
                  isCurrent
                    ? "bg-violet-600 text-white motion-safe:animate-pulse"
                    : "bg-violet-200 text-violet-800"
                }`}
              >
                {isCurrent ? "•" : "✓"}
              </span>
              <span className={isCurrent ? "font-bold" : "font-medium text-violet-700"}>
                {step}
                {isCurrent ? "..." : ""}
                <span className="sr-only">{isCurrent ? " (em andamento)" : " (concluído)"}</span>
              </span>
            </li>
          );
        })}
      </ol>
      {text ? (
        <div className="mt-2.5 border-t border-violet-200 pt-2.5 text-sm leading-6 text-text-primary sm:text-base">
          <AssistantMessageContent content={text} />
        </div>
      ) : null}
    </div>
  );
}
