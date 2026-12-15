"use client";

import { useId, useState } from "react";

type Rating = "UP" | "DOWN";

type Props = {
  messageId: string;
  question: string | null;
  answer: string;
  value: Rating | undefined;
  disabled?: boolean;
  onRated: (rating: Rating) => void;
};

async function postFeedback(body: Record<string, unknown>) {
  const response = await fetch("/api/assistant/feedback", {
    method: "POST",
    credentials: "same-origin",
    cache: "no-store",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return response.ok;
}

// 👍/👎 under an answer. 👎 also offers an optional note ("o que faltou?").
export function AssistantFeedbackControl({ messageId, question, answer, value, disabled = false, onRated }: Props) {
  const [sending, setSending] = useState(false);
  const [failed, setFailed] = useState(false);
  const [comment, setComment] = useState("");
  const [commentSent, setCommentSent] = useState(false);
  const commentId = useId();

  const payload = (rating: Rating, note: string | null) => ({
    messageId,
    rating,
    question: question?.slice(0, 2000) ?? null,
    answer: answer.slice(0, 4000),
    comment: note,
  });

  async function rate(rating: Rating) {
    if (sending || disabled || rating === value) return;
    setSending(true);
    setFailed(false);
    try {
      if (await postFeedback(payload(rating, null))) {
        onRated(rating);
        setCommentSent(false);
      } else setFailed(true);
    } catch {
      setFailed(true);
    } finally {
      setSending(false);
    }
  }

  async function sendComment() {
    const note = comment.trim();
    if (!note || sending || value !== "DOWN") return;
    setSending(true);
    setFailed(false);
    try {
      if (await postFeedback(payload("DOWN", note.slice(0, 500)))) setCommentSent(true);
      else setFailed(true);
    } catch {
      setFailed(true);
    } finally {
      setSending(false);
    }
  }

  const buttonClass = (active: boolean) =>
    `nk-focus inline-flex size-10 items-center justify-center rounded-full border text-base transition disabled:opacity-50 ${
      active ? "border-brand-charcoal bg-brand-charcoal" : "border-transparent hover:border-border-neutral hover:bg-white"
    }`;

  return (
    <div className="mt-1 px-1">
      <div className="flex items-center gap-1">
        <button type="button" aria-label="Resposta útil" aria-pressed={value === "UP"}
          disabled={disabled || sending} onClick={() => void rate("UP")} className={buttonClass(value === "UP")}>
          <span aria-hidden="true">👍</span>
        </button>
        <button type="button" aria-label="Resposta ruim" aria-pressed={value === "DOWN"}
          disabled={disabled || sending} onClick={() => void rate("DOWN")} className={buttonClass(value === "DOWN")}>
          <span aria-hidden="true">👎</span>
        </button>
        <span role="status" aria-live="polite" className="ml-1 text-xs font-semibold text-text-muted">
          {failed ? "Não foi possível salvar. Tente de novo."
            : value === "UP" ? "Obrigado!"
              : value === "DOWN" && commentSent ? "Obrigado, anotado."
                : value === "DOWN" ? "Obrigado. Quer dizer o que faltou?" : ""}
        </span>
      </div>
      {value === "DOWN" && !commentSent ? (
        <form className="mt-1 flex gap-2" onSubmit={(event) => { event.preventDefault(); void sendComment(); }}>
          <label htmlFor={commentId} className="sr-only">O que faltou na resposta?</label>
          <input id={commentId} value={comment} maxLength={500} onChange={(event) => setComment(event.target.value)}
            placeholder="Ex.: faltou o saldo sem kit"
            className="nk-focus min-h-10 min-w-0 flex-1 rounded-xl border border-border-neutral bg-white px-3 text-sm text-text-primary" />
          <button type="submit" disabled={sending || !comment.trim()}
            className="nk-focus min-h-10 rounded-xl bg-brand-charcoal px-3 text-sm font-black text-white disabled:opacity-50">
            Enviar
          </button>
        </form>
      ) : null}
    </div>
  );
}
