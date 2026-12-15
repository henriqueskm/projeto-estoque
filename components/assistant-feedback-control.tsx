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

  // Discreet: small, grey and faded until used; the chosen one keeps its color.
  const buttonClass = (active: boolean) =>
    `nk-focus inline-flex size-8 items-center justify-center rounded-full text-[0.8rem] transition disabled:cursor-not-allowed ${
      active ? "opacity-100" : value ? "opacity-20 grayscale hover:opacity-60" : "opacity-35 grayscale hover:opacity-80 hover:grayscale-0"
    }`;

  return (
    <div className="mt-0.5 px-0.5">
      <div className="flex items-center">
        <button type="button" aria-label="Resposta útil" aria-pressed={value === "UP"}
          disabled={disabled || sending} onClick={() => void rate("UP")} className={buttonClass(value === "UP")}>
          <span aria-hidden="true">👍</span>
        </button>
        <button type="button" aria-label="Resposta ruim" aria-pressed={value === "DOWN"}
          disabled={disabled || sending} onClick={() => void rate("DOWN")} className={buttonClass(value === "DOWN")}>
          <span aria-hidden="true">👎</span>
        </button>
        <span role="status" aria-live="polite" className="ml-1 text-[0.7rem] font-medium text-text-muted">
          {failed ? "Não foi possível salvar."
            : value === "DOWN" && commentSent ? "Anotado."
              : value === "DOWN" ? "O que faltou? (opcional)" : ""}
        </span>
      </div>
      {value === "DOWN" && !commentSent ? (
        <form className="mt-0.5 flex max-w-sm gap-1.5" onSubmit={(event) => { event.preventDefault(); void sendComment(); }}>
          <label htmlFor={commentId} className="sr-only">O que faltou na resposta?</label>
          <input id={commentId} value={comment} maxLength={500} onChange={(event) => setComment(event.target.value)}
            placeholder="Ex.: faltou o saldo sem kit"
            className="nk-focus h-8 min-w-0 flex-1 rounded-lg border border-border-neutral bg-white px-2.5 text-xs text-text-primary" />
          <button type="submit" disabled={sending || !comment.trim()}
            className="nk-focus h-8 rounded-lg border border-border-neutral bg-white px-2.5 text-xs font-bold text-text-primary disabled:opacity-40">
            Enviar
          </button>
        </form>
      ) : null}
    </div>
  );
}
