"use client";

import { useCallback, useEffect, useRef, useState, type MouseEvent, type PointerEvent } from "react";
import { ChevronDownIcon, LockIcon, MicrophoneIcon, SendIcon, TrashIcon } from "@/components/icons";
import {
  AssistantVoicePreparationError,
  preferredAssistantVoiceRecorderMimeType,
  createAssistantVoiceUpload,
} from "@/lib/assistant-voice-audio";
import { assistantVoiceBitsPerSecond, assistantVoiceClientTimeoutMs, assistantVoiceMaxDurationSeconds, assistantVoiceUploadFormat } from "@/lib/assistant-voice-contract";
import {
  resolveVoiceHoldGesture,
  resolveVoiceRelease,
  voiceCancelDistance,
  voiceHoldDelayMs,
  voiceLockDistance,
} from "@/lib/assistant-voice-gesture";
import { discardAssistantVoicePermissionResult } from "@/lib/assistant-voice-permission-guard";

type AssistantVoiceDictationState =
  | "idle"
  | "requesting_permission"
  | "recording"
  | "preparing_audio"
  | "transcribing"
  | "error";

type AssistantVoiceDictationProps = {
  disabled: boolean;
  cameraOpen: boolean;
  onBusyChange: (isBusy: boolean) => void;
  onRequestStart: () => void;
  onTranscript: (transcript: string) => boolean;
};

function voiceMessage(error: unknown) {
  if (error instanceof DOMException) {
    if (error.name === "NotAllowedError" || error.name === "SecurityError") {
      return "Permita o acesso ao microfone para usar o ditado.";
    }
    if (error.name === "NotFoundError") {
      return "Não encontramos um microfone disponível neste dispositivo.";
    }
  }
  return "Não foi possível iniciar a gravação. Tente novamente.";
}

const holdHintDurationMs = 3_000;

function elapsedLabel(seconds: number) {
  const safe = Math.min(seconds, assistantVoiceMaxDurationSeconds);
  return `${Math.floor(safe / 60)}:${String(safe % 60).padStart(2, "0")}`;
}

export function AssistantVoiceDictation({
  disabled,
  cameraOpen,
  onBusyChange,
  onRequestStart,
  onTranscript,
}: AssistantVoiceDictationProps) {
  const [state, setState] = useState<AssistantVoiceDictationState>("idle");
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [message, setMessage] = useState<string | null>(null);
  const [isLocked, setIsLocked] = useState(false);
  const [drag, setDrag] = useState({ x: 0, y: 0 });
  const [showHoldHint, setShowHoldHint] = useState(false);
  const pressRef = useRef<{ pointerId: number; x: number; y: number; deltaX: number; deltaY: number } | null>(null);
  const holdTimerRef = useRef<number | null>(null);
  const hintTimerRef = useRef<number | null>(null);
  const onTranscriptRef = useRef(onTranscript);
  const streamRef = useRef<MediaStream | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const stopModeRef = useRef<"cancel" | "transcribe">("cancel");
  const stateRef = useRef<AssistantVoiceDictationState>("idle");
  const startedAtRef = useRef<number | null>(null);
  const elapsedTimerRef = useRef<number | null>(null);
  const limitTimerRef = useRef<number | null>(null);
  const processingIdRef = useRef(0);
  const permissionRequestIdRef = useRef(0);
  const requestAbortRef = useRef<AbortController | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    onTranscriptRef.current = onTranscript;
  }, [onTranscript]);

  const transition = useCallback((nextState: AssistantVoiceDictationState) => {
    stateRef.current = nextState;
    if (mountedRef.current) setState(nextState);
  }, []);

  const clearTimers = useCallback(() => {
    if (elapsedTimerRef.current !== null) {
      window.clearInterval(elapsedTimerRef.current);
      elapsedTimerRef.current = null;
    }
    if (limitTimerRef.current !== null) {
      window.clearTimeout(limitTimerRef.current);
      limitTimerRef.current = null;
    }
    startedAtRef.current = null;
  }, []);

  const stopTracks = useCallback(() => {
    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
  }, []);

  const clearPendingWork = useCallback(() => {
    processingIdRef.current += 1;
    requestAbortRef.current?.abort();
    requestAbortRef.current = null;
    chunksRef.current = [];
    clearTimers();
  }, [clearTimers]);

  const showError = useCallback((nextMessage: string) => {
    clearPendingWork();
    const recorder = recorderRef.current;
    recorderRef.current = null;
    if (recorder) {
      recorder.ondataavailable = null;
      recorder.onstop = null;
      recorder.onerror = null;
      if (recorder.state !== "inactive") recorder.stop();
    }
    stopTracks();
    setMessage(nextMessage);
    transition("error");
  }, [clearPendingWork, stopTracks, transition]);

  const finishTranscription = useCallback(async (blob: Blob, processingId: number) => {
    const preparationStartedAt = performance.now();
    const originalFormat = assistantVoiceUploadFormat(blob.type);
    transition(originalFormat ? "transcribing" : "preparing_audio");
    setMessage(originalFormat ? "Transcrevendo..." : "Preparando áudio...");
    try {
      const audio = await createAssistantVoiceUpload(blob);
      const clientPreparationMs = performance.now() - preparationStartedAt;
      if (processingId !== processingIdRef.current) return;
      transition("transcribing");
      setMessage("Transcrevendo...");
      const abortController = new AbortController();
      requestAbortRef.current = abortController;
      const requestTimeout = window.setTimeout(
        () => abortController.abort(),
        assistantVoiceClientTimeoutMs,
      );
      const formData = new FormData();
      formData.append("audio", audio);
      let response: Response;
      let body: unknown;
      const uploadStartedAt = performance.now();
      try {
        response = await fetch("/api/assistant/transcribe", {
          method: "POST",
          body: formData,
          signal: abortController.signal,
        });
        body = await response.json().catch(() => null);
      } finally {
        window.clearTimeout(requestTimeout);
        if (requestAbortRef.current === abortController) {
          requestAbortRef.current = null;
        }
      }
      if (processingId !== processingIdRef.current) return;
      if (process.env.NODE_ENV !== "production") console.info("assistant_voice_client", {
        preparation: originalFormat ? "original" : "wav_fallback",
        clientPreparationMs, uploadAndProviderMs: performance.now() - uploadStartedAt,
        totalMs: performance.now() - preparationStartedAt,
      });
      const transcript = body && typeof body === "object" && !Array.isArray(body)
        ? (body as { transcript?: unknown }).transcript
        : null;
      if (!response.ok || typeof transcript !== "string" || !transcript.trim()) {
        const safeError = body && typeof body === "object" && !Array.isArray(body)
          ? (body as { error?: unknown }).error
          : null;
        throw new Error(
          typeof safeError === "string" && safeError.trim()
            ? safeError
            : "Não foi possível transcrever agora. Tente novamente em alguns instantes.",
        );
      }
      if (!onTranscriptRef.current(transcript)) {
        throw new Error("A transcrição ficou muito longa para o campo de mensagem.");
      }
      chunksRef.current = [];
      setMessage(null);
      transition("idle");
    } catch (error) {
      if (processingId !== processingIdRef.current) return;
      const safeMessage = error instanceof AssistantVoicePreparationError
        ? error.message
        : error instanceof Error && error.name === "AbortError"
          ? "Não foi possível transcrever agora. Tente novamente."
          : error instanceof Error && error.message
            ? error.message
            : "Não foi possível transcrever agora. Tente novamente.";
      showError(safeMessage);
    }
  }, [showError, transition]);

  const stopRecording = useCallback((shouldTranscribe: boolean) => {
    if (stateRef.current !== "recording") return;
    clearTimers();
    stopModeRef.current = shouldTranscribe ? "transcribe" : "cancel";
    const recorder = recorderRef.current;
    if (!recorder || recorder.state === "inactive") {
      recorderRef.current = null;
      stopTracks();
      chunksRef.current = [];
      transition("idle");
      return;
    }
    if (shouldTranscribe) {
      const direct = assistantVoiceUploadFormat(recorder.mimeType || "audio/webm");
      transition(direct ? "transcribing" : "preparing_audio");
      setMessage(direct ? "Transcrevendo..." : "Preparando áudio...");
    } else {
      stopTracks();
      transition("idle");
      setMessage(null);
    }
    recorder.stop();
  }, [clearTimers, stopTracks, transition]);

  const cancelPendingPreparation = useCallback(() => {
    clearPendingWork();
    stopTracks();
    setMessage(null);
    transition("idle");
  }, [clearPendingWork, stopTracks, transition]);

  const startRecording = useCallback(async () => {
    const currentState = stateRef.current;
    if (disabled || cameraOpen || (currentState !== "idle" && currentState !== "error")) return;
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
      showError("Este navegador não permite gravação de áudio.");
      return;
    }

    // Wakes the server while the person is still talking, so the upload does not
    // pay for a cold start.
    void fetch("/api/assistant/transcribe", { method: "GET", cache: "no-store" }).catch(() => undefined);
    onRequestStart();
    onBusyChange(true);
    const permissionRequestId = permissionRequestIdRef.current + 1;
    permissionRequestIdRef.current = permissionRequestId;
    setMessage(null);
    setElapsedSeconds(0);
    transition("requesting_permission");
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const permissionRequestWasDiscarded = discardAssistantVoicePermissionResult({
        stream,
        isMounted: mountedRef.current,
        isCurrent: permissionRequestId === permissionRequestIdRef.current,
        state: stateRef.current,
        isHidden: document.visibilityState === "hidden",
      });
      if (permissionRequestWasDiscarded) {
        if (
          mountedRef.current &&
          permissionRequestId === permissionRequestIdRef.current &&
          stateRef.current === "requesting_permission" &&
          document.visibilityState === "hidden"
        ) {
          setMessage("A gravação foi cancelada ao deixar o app em segundo plano.");
          transition("error");
        }
        return;
      }
      streamRef.current = stream;
      chunksRef.current = [];
      stopModeRef.current = "cancel";
      const mimeType = typeof MediaRecorder.isTypeSupported === "function"
        ? preferredAssistantVoiceRecorderMimeType(
          MediaRecorder.isTypeSupported.bind(MediaRecorder),
        )
        : null;
      const recorder = mimeType
        ? new MediaRecorder(stream, { mimeType, audioBitsPerSecond: assistantVoiceBitsPerSecond })
        : new MediaRecorder(stream, { audioBitsPerSecond: assistantVoiceBitsPerSecond });
      recorderRef.current = recorder;
      recorder.ondataavailable = (event) => {
        if (event.data.size) chunksRef.current.push(event.data);
      };
      recorder.onerror = () => {
        if (recorderRef.current === recorder) {
          showError("Não foi possível concluir a gravação. Tente novamente.");
        }
      };
      recorder.onstop = () => {
        if (recorderRef.current !== recorder) return;
        recorderRef.current = null;
        stopTracks();
        const shouldTranscribe = stopModeRef.current === "transcribe";
        const chunks = chunksRef.current;
        chunksRef.current = [];
        if (!shouldTranscribe) return;
        const blob = new Blob(chunks, { type: recorder.mimeType || "audio/webm" });
        if (!blob.size) {
          showError("Não consegui identificar uma fala nesse áudio.");
          return;
        }
        const processingId = processingIdRef.current + 1;
        processingIdRef.current = processingId;
        void finishTranscription(blob, processingId);
      };
      stream.addEventListener("inactive", () => {
        if (stateRef.current === "recording" && recorderRef.current === recorder) {
          showError("A gravação foi interrompida. Tente novamente.");
        }
      });
      recorder.start(250);
      startedAtRef.current = Date.now();
      elapsedTimerRef.current = window.setInterval(() => {
        if (!startedAtRef.current) return;
        setElapsedSeconds(
          Math.min(
            assistantVoiceMaxDurationSeconds,
            Math.floor((Date.now() - startedAtRef.current) / 1_000),
          ),
        );
      }, 250);
      limitTimerRef.current = window.setTimeout(() => {
        stopRecording(true);
      }, assistantVoiceMaxDurationSeconds * 1_000);
      transition("recording");
    } catch (error) {
      if (permissionRequestId !== permissionRequestIdRef.current) return;
      stopTracks();
      showError(voiceMessage(error));
    }
  }, [cameraOpen, disabled, finishTranscription, onBusyChange, onRequestStart, showError, stopRecording, stopTracks, transition]);

  useEffect(() => {
    const isBusy = state !== "idle" && state !== "error";
    onBusyChange(isBusy);
  }, [onBusyChange, state]);

  useEffect(() => {
    function handleVisibilityChange() {
      if (document.visibilityState !== "hidden") return;
      if (stateRef.current === "requesting_permission") {
        permissionRequestIdRef.current += 1;
        clearTimers();
        stopTracks();
        chunksRef.current = [];
        setMessage("A gravação foi cancelada ao deixar o app em segundo plano.");
        transition("error");
        return;
      }
      if (stateRef.current !== "recording") return;
      stopModeRef.current = "cancel";
      clearTimers();
      const recorder = recorderRef.current;
      if (recorder && recorder.state !== "inactive") recorder.stop();
      stopTracks();
      chunksRef.current = [];
      setMessage("A gravação foi cancelada ao deixar o app em segundo plano.");
      transition("error");
    }

    document.addEventListener("visibilitychange", handleVisibilityChange);
    return () => document.removeEventListener("visibilitychange", handleVisibilityChange);
  }, [clearTimers, stopTracks, transition]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (holdTimerRef.current !== null) window.clearTimeout(holdTimerRef.current);
      if (hintTimerRef.current !== null) window.clearTimeout(hintTimerRef.current);
      clearPendingWork();
      const recorder = recorderRef.current;
      recorderRef.current = null;
      if (recorder && recorder.state !== "inactive") recorder.stop();
      stopTracks();
      onBusyChange(false);
    };
  }, [clearPendingWork, onBusyChange, stopTracks]);

  const isRecording = state === "recording";
  const isCapturing = isRecording || state === "requesting_permission";
  const isProcessing = state === "preparing_audio" || state === "transcribing";
  const isHolding = isCapturing && !isLocked;
  const canStart = !disabled && !cameraOpen && (state === "idle" || state === "error");
  const remainingSeconds = assistantVoiceMaxDurationSeconds - elapsedSeconds;

  function clearHoldTimer() {
    if (holdTimerRef.current !== null) window.clearTimeout(holdTimerRef.current);
    holdTimerRef.current = null;
  }

  function hideHoldHint() {
    if (hintTimerRef.current !== null) window.clearTimeout(hintTimerRef.current);
    hintTimerRef.current = null;
    setShowHoldHint(false);
  }

  function explainHold() {
    hideHoldHint();
    setShowHoldHint(true);
    hintTimerRef.current = window.setTimeout(() => setShowHoldHint(false), holdHintDurationMs);
  }

  function lockRecording() {
    pressRef.current = null;
    setDrag({ x: 0, y: 0 });
    setIsLocked(true);
  }

  function discardRecording() {
    pressRef.current = null;
    setDrag({ x: 0, y: 0 });
    if (stateRef.current === "requesting_permission") permissionRequestIdRef.current += 1;
    if (stateRef.current === "recording") stopRecording(false);
    else cancelPendingPreparation();
  }

  function handlePointerDown(event: PointerEvent<HTMLButtonElement>) {
    if (!canStart || event.button !== 0 || !event.isPrimary) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    pressRef.current = { pointerId: event.pointerId, x: event.clientX, y: event.clientY, deltaX: 0, deltaY: 0 };
    hideHoldHint();
    setIsLocked(false);
    setDrag({ x: 0, y: 0 });
    clearHoldTimer();
    holdTimerRef.current = window.setTimeout(() => {
      holdTimerRef.current = null;
      if (!pressRef.current) return;
      void startRecording();
      applyDrag();
    }, voiceHoldDelayMs);
  }

  function applyDrag() {
    const press = pressRef.current;
    if (!press) return;
    const gesture = resolveVoiceHoldGesture(press.deltaX, press.deltaY);
    if (gesture === "lock") lockRecording();
    else if (gesture === "cancel") discardRecording();
    else setDrag({ x: Math.min(0, press.deltaX), y: Math.min(0, press.deltaY) });
  }

  function handlePointerMove(event: PointerEvent<HTMLButtonElement>) {
    const press = pressRef.current;
    if (!press || press.pointerId !== event.pointerId) return;
    press.deltaX = event.clientX - press.x;
    press.deltaY = event.clientY - press.y;
    // Nothing is being recorded yet: the drag is applied when the hold begins.
    if (holdTimerRef.current === null) applyDrag();
  }

  function handlePointerUp(event: PointerEvent<HTMLButtonElement>) {
    const press = pressRef.current;
    if (!press || press.pointerId !== event.pointerId) return;
    const wasTap = holdTimerRef.current !== null;
    clearHoldTimer();
    // The recording already ended by itself (time limit or microphone error).
    const isOpen = stateRef.current === "requesting_permission" || stateRef.current === "recording";
    if (!wasTap && !isOpen) {
      pressRef.current = null;
      setDrag({ x: 0, y: 0 });
      return;
    }
    const recordedMs = stateRef.current === "recording" && startedAtRef.current !== null
      ? Date.now() - startedAtRef.current
      : null;
    if (resolveVoiceRelease(recordedMs) === "send") {
      pressRef.current = null;
      setDrag({ x: 0, y: 0 });
      stopRecording(true);
      return;
    }
    if (isOpen) discardRecording();
    pressRef.current = null;
    explainHold();
  }

  // The system can take the touch away (notification, call). Keep what was said
  // and let the person decide with the hands-free buttons. Before the microphone
  // is ready (permission prompt) there is nothing to keep.
  function handlePointerCancel(event: PointerEvent<HTMLButtonElement>) {
    if (pressRef.current?.pointerId !== event.pointerId) return;
    if (stateRef.current === "recording") {
      lockRecording();
      return;
    }
    clearHoldTimer();
    if (stateRef.current === "requesting_permission") {
      discardRecording();
      explainHold();
    }
    pressRef.current = null;
  }

  // Keyboard and screen readers have no press-and-hold: they start hands-free.
  function handleClick(event: MouseEvent<HTMLButtonElement>) {
    if (event.detail !== 0 || !canStart) return;
    hideHoldHint();
    setIsLocked(true);
    void startRecording();
  }

  return (
    <>
      {isCapturing || isProcessing ? (
        <div
          role="status"
          aria-live="polite"
          className={`absolute inset-0 z-10 flex min-h-11 items-center gap-2 rounded-xl bg-surface pl-1 text-sm font-semibold text-text-primary ${isHolding ? "pr-14" : ""}`}
        >
          {isHolding ? (
            <span aria-hidden="true" className="inline-flex size-11 shrink-0 items-center justify-center text-red-700">
              <TrashIcon className="size-5" style={{ transform: `scale(${1 + Math.min(1, -drag.x / voiceCancelDistance) * 0.35})` }} />
            </span>
          ) : state === "transcribing" ? null : (
            <button
              type="button"
              onClick={discardRecording}
              className="nk-focus inline-flex size-11 shrink-0 items-center justify-center rounded-xl text-red-700 transition hover:bg-red-50"
              aria-label="Excluir gravação"
            >
              <TrashIcon className="size-5" />
            </button>
          )}

          {isCapturing ? (
            <>
              <span aria-hidden="true" className={`size-2.5 shrink-0 rounded-full bg-red-600 ${isRecording ? "motion-safe:animate-pulse" : "opacity-30"}`} />
              <span className="sr-only">{isRecording ? "Gravando" : "Preparando o microfone"}</span>
              <span aria-hidden="true" className="shrink-0 font-mono tabular-nums">{elapsedLabel(elapsedSeconds)}</span>
              <span
                className="min-w-0 flex-1 truncate text-center text-xs text-text-muted"
                style={isHolding ? { transform: `translateX(${drag.x / 2}px)`, opacity: 1 - Math.min(0.7, -drag.x / voiceCancelDistance) } : undefined}
              >
                {!isRecording
                  ? "Preparando o microfone..."
                  : remainingSeconds <= 10
                    ? `Envia sozinho em ${remainingSeconds}s`
                    : isHolding ? "‹ Deslize para excluir" : "Gravando..."}
              </span>
            </>
          ) : (
            <span className="flex min-w-0 flex-1 items-center gap-2 px-3 text-text-muted">
              <span aria-hidden="true" className="size-4 shrink-0 rounded-full border-2 border-border-neutral border-t-violet-700 motion-safe:animate-spin" />
              {message ?? "Preparando áudio..."}
            </span>
          )}

          {isRecording && isLocked ? (
            <button
              type="button"
              onClick={() => stopRecording(true)}
              aria-label="Enviar gravação"
              className="nk-focus inline-flex size-11 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-violet-700 to-blue-700 text-white transition hover:from-violet-800 hover:to-blue-800"
            >
              <SendIcon className="size-5" />
            </button>
          ) : null}
        </div>
      ) : null}

      <div className={`relative shrink-0 ${isHolding ? "z-20" : ""}`}>
        {isHolding ? (
          <span
            aria-hidden="true"
            className="pointer-events-none absolute bottom-[calc(100%+1.25rem)] left-1/2 flex w-10 -translate-x-1/2 flex-col items-center gap-1 rounded-full border border-border-neutral bg-surface py-2.5 text-text-primary shadow-lg"
          >
            <LockIcon className="size-4" />
            <ChevronDownIcon className="size-4 rotate-180 text-text-muted motion-safe:animate-bounce" />
          </span>
        ) : null}
        {showHoldHint ? (
          <span
            role="status"
            className="pointer-events-none absolute right-0 bottom-[calc(100%+0.75rem)] z-20 rounded-xl bg-brand-charcoal px-3 py-2 text-xs font-semibold whitespace-nowrap text-white shadow-lg"
          >
            Segure para gravar, solte para enviar
          </span>
        ) : null}
        <button
          type="button"
          disabled={!canStart && !isHolding}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerCancel}
          onClick={handleClick}
          onContextMenu={(event) => event.preventDefault()}
          aria-label="Gravar mensagem por voz"
          title="Segure para gravar, solte para enviar"
          style={isHolding ? { transform: `translateY(${Math.max(-voiceLockDistance, drag.y)}px) scale(1.3)` } : undefined}
          className={`nk-focus inline-flex size-11 touch-none items-center justify-center rounded-xl text-white transition-colors select-none [-webkit-touch-callout:none] disabled:cursor-not-allowed disabled:opacity-35 ${isHolding ? "bg-red-700 shadow-lg" : "bg-gradient-to-br from-violet-700 to-blue-700 hover:from-violet-800 hover:to-blue-800"}`}
        >
          <MicrophoneIcon className="size-5" />
        </button>
      </div>

      {state === "error" && message ? (
        <p role="status" aria-live="polite" className="order-last basis-full px-1 text-xs leading-5 font-semibold text-red-800">
          {message}
        </p>
      ) : null}
    </>
  );
}
