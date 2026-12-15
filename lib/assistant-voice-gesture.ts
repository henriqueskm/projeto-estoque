// Press-and-hold recording, like a messaging app: release sends, slide up keeps
// recording hands-free, slide left discards. A quick tap also goes hands-free.
export const voiceLockDistance = 56;
export const voiceCancelDistance = 88;
export const voiceTapMaxMs = 350;

export type VoiceHoldGesture = "hold" | "lock" | "cancel";

export function resolveVoiceHoldGesture(deltaX: number, deltaY: number): VoiceHoldGesture {
  const up = -deltaY;
  const left = -deltaX;
  if (up >= voiceLockDistance && up >= left) return "lock";
  if (left >= voiceCancelDistance && left > up) return "cancel";
  return "hold";
}

// Releasing before the microphone is ready never sends: it goes hands-free.
export function resolveVoiceRelease(heldMs: number, isRecording: boolean): "send" | "lock" {
  return isRecording && heldMs >= voiceTapMaxMs ? "send" : "lock";
}
