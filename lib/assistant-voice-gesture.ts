// Press-and-hold recording, like a messaging app: release sends, slide up keeps
// recording hands-free, slide left discards. A quick tap records nothing.
export const voiceLockDistance = 56;
export const voiceCancelDistance = 88;
export const voiceHoldDelayMs = 200;
export const voiceMinRecordingMs = 500;

export type VoiceHoldGesture = "hold" | "lock" | "cancel";

export function resolveVoiceHoldGesture(deltaX: number, deltaY: number): VoiceHoldGesture {
  const up = -deltaY;
  const left = -deltaX;
  if (up >= voiceLockDistance && up >= left) return "lock";
  if (left >= voiceCancelDistance && left > up) return "cancel";
  return "hold";
}

// Releasing too early (a tap, or before the microphone is ready) sends nothing:
// the person is told to hold. `recordedMs` is null while nothing was recorded.
export function resolveVoiceRelease(recordedMs: number | null): "send" | "hint" {
  return recordedMs !== null && recordedMs >= voiceMinRecordingMs ? "send" : "hint";
}
