import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  assistantVoiceBitsPerSample,
  assistantVoiceChannels,
  assistantVoiceMaxDurationSeconds,
  assistantVoiceSampleRate,
  readAssistantVoiceWavInfo,
  validateAssistantVoiceWav,
} from "../lib/assistant-voice-contract.ts";
import {
  resetAssistantVoiceRateLimitForTests,
  takeAssistantVoiceTranscriptionSlot,
} from "../lib/assistant-voice-rate-limit.ts";
import {
  resolveVoiceHoldGesture,
  resolveVoiceRelease,
} from "../lib/assistant-voice-gesture.ts";
import { discardAssistantVoicePermissionResult } from "../lib/assistant-voice-permission-guard.ts";
import { requestOpenAIMedia } from "../lib/ai/openai-media-provider.ts";

const read = (path) =>
  readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

function pcmWav({
  seconds = 1,
  sampleRate = assistantVoiceSampleRate,
  channels = assistantVoiceChannels,
  bitsPerSample = assistantVoiceBitsPerSample,
} = {}) {
  const blockAlign = channels * (bitsPerSample / 8);
  const dataBytes = Math.round(seconds * sampleRate) * blockAlign;
  const bytes = new Uint8Array(44 + dataBytes);
  const view = new DataView(bytes.buffer);
  for (const [offset, value] of [[0, "RIFF"], [8, "WAVE"], [12, "fmt "], [36, "data"]]) {
    for (let index = 0; index < value.length; index += 1) {
      view.setUint8(offset + index, value.charCodeAt(index));
    }
  }
  view.setUint32(4, 36 + dataBytes, true);
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, channels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * blockAlign, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, bitsPerSample, true);
  view.setUint32(40, dataBytes, true);
  return bytes;
}

test("aceita somente WAV PCM mono de 16 kHz até sessenta segundos", () => {
  const valid = pcmWav({ seconds: assistantVoiceMaxDurationSeconds });
  assert.deepEqual(readAssistantVoiceWavInfo(valid), {
    channels: assistantVoiceChannels,
    sampleRate: assistantVoiceSampleRate,
    bitsPerSample: assistantVoiceBitsPerSample,
    dataBytes: assistantVoiceMaxDurationSeconds * assistantVoiceSampleRate * 2,
    durationSeconds: assistantVoiceMaxDurationSeconds,
  });
  assert.equal(validateAssistantVoiceWav(valid).ok, true);
  assert.deepEqual(validateAssistantVoiceWav(pcmWav({
    seconds: assistantVoiceMaxDurationSeconds + 0.1,
  })), {
    ok: false,
    reason: "duration",
  });
  assert.deepEqual(validateAssistantVoiceWav(pcmWav({ sampleRate: 44_100 })), {
    ok: false,
    reason: "format",
  });
  assert.deepEqual(validateAssistantVoiceWav(pcmWav({ channels: 2 })), {
    ok: false,
    reason: "format",
  });
  assert.deepEqual(validateAssistantVoiceWav(pcmWav({ bitsPerSample: 8 })), {
    ok: false,
    reason: "format",
  });
  assert.deepEqual(validateAssistantVoiceWav(new Uint8Array([1, 2, 3])), {
    ok: false,
    reason: "format",
  });
});

test("gestos: arrastar para cima trava, para a esquerda exclui, movimento pequeno continua", () => {
  assert.equal(resolveVoiceHoldGesture(0, 0), "hold");
  assert.equal(resolveVoiceHoldGesture(-40, -30), "hold");
  assert.equal(resolveVoiceHoldGesture(-10, -60), "lock");
  assert.equal(resolveVoiceHoldGesture(-90, -10), "cancel");
  assert.equal(resolveVoiceHoldGesture(120, 80), "hold", "direita e baixo não fazem nada");
  assert.equal(resolveVoiceHoldGesture(-90, -120), "lock", "na diagonal vale a direção maior");
});

test("soltar envia o que foi gravado; toque rápido só ensina a segurar", () => {
  assert.equal(resolveVoiceRelease(1_500), "send");
  assert.equal(resolveVoiceRelease(120), "hint", "curto demais para ter fala");
  assert.equal(resolveVoiceRelease(null), "hint", "nada foi gravado ainda");

  const component = read("components/assistant-voice-dictation.tsx");
  const pointerDown = component.match(/function handlePointerDown[\s\S]*?\n  }\r?\n/)?.[0] ?? "";
  assert.match(pointerDown, /setTimeout\(\(\) => \{[\s\S]*startRecording\(\)[\s\S]*\}, voiceHoldDelayMs\)/);
  const pointerUp = component.match(/function handlePointerUp[\s\S]*?\n  }\r?\n/)?.[0] ?? "";
  assert.match(pointerUp, /explainHold\(\)/);
  assert.doesNotMatch(pointerUp, /lockRecording|startRecording/, "soltar nunca deixa gravando");
  assert.match(component, /Segure para gravar, solte para enviar/);
});

test("aplica um limite curto por usuário sem persistir áudio ou transcrição", () => {
  resetAssistantVoiceRateLimitForTests();
  for (let request = 0; request < 40; request += 1) {
    assert.equal(takeAssistantVoiceTranscriptionSlot("profile-a", 10_000), true);
  }
  assert.equal(takeAssistantVoiceTranscriptionSlot("profile-a", 10_000), false);
  assert.equal(takeAssistantVoiceTranscriptionSlot("profile-b", 10_000), true);
  assert.equal(takeAssistantVoiceTranscriptionSlot("profile-a", 610_001), true);
});

test("descarta stream que chega após permissão ficar em background, sem iniciar recorder", () => {
  const stoppedTracks = [];
  const stream = {
    getTracks: () => [
      { stop: () => stoppedTracks.push("audio") },
      { stop: () => stoppedTracks.push("video") },
    ],
  };
  const discarded = discardAssistantVoicePermissionResult({
    stream,
    isMounted: true,
    isCurrent: true,
    state: "requesting_permission",
    isHidden: true,
  });

  assert.equal(discarded, true);
  assert.deepEqual(stoppedTracks, ["audio", "video"]);

  const staleTracks = [];
  assert.equal(
    discardAssistantVoicePermissionResult({
      stream: { getTracks: () => [{ stop: () => staleTracks.push("audio") }] },
      isMounted: true,
      isCurrent: false,
      state: "requesting_permission",
      isHidden: false,
    }),
    true,
  );
  assert.deepEqual(staleTracks, ["audio"]);
});

test("preserva a gravação visível e a proteção existente para recording em background", () => {
  const stoppedTracks = [];
  const stream = { getTracks: () => [{ stop: () => stoppedTracks.push("audio") }] };
  assert.equal(
    discardAssistantVoicePermissionResult({
      stream,
      isMounted: true,
      isCurrent: true,
      state: "requesting_permission",
      isHidden: false,
    }),
    false,
  );
  assert.deepEqual(stoppedTracks, []);

  const component = read("components/assistant-voice-dictation.tsx");
  assert.match(component, /stateRef\.current === "requesting_permission"/);
  assert.match(component, /if \(stateRef\.current !== "recording"\) return/);
  assert.match(component, /document\.visibilityState === "hidden"/);
  assert.match(component, /discardAssistantVoicePermissionResult\(/);
  assert.match(component, /permissionRequestId === permissionRequestIdRef\.current/);
  assert.ok(
    component.indexOf("const permissionRequestWasDiscarded") <
      component.indexOf("new MediaRecorder(stream"),
  );
  assert.match(component, /new MediaRecorder\(stream/);
});

test("a normalização no navegador gera WAV PCM mono e libera AudioContext", () => {
  const audio = read("lib/assistant-voice-audio.ts");

  assert.match(audio, /audio\/webm;codecs=opus/);
  assert.match(audio, /audio\/ogg;codecs=opus/);
  assert.match(audio, /encodeAssistantVoiceWav/);
  assert.match(audio, /resampleAssistantVoiceToMono/);
  assert.match(audio, /new File\(\[wav\], "ditado-assistente\.wav"/);
  assert.match(audio, /type: assistantVoiceMimeType/);
  assert.match(audio, /await context\.close\(\)\.catch/);
  assert.doesNotMatch(audio, /ffmpeg|URL\.createObjectURL|localStorage|sessionStorage/);
});

test("a captura pede microfone somente por gesto, limita duração e encerra streams", () => {
  const component = read("components/assistant-voice-dictation.tsx");

  assert.ok(component.includes("navigator.mediaDevices.getUserMedia({ audio: true })"));
  assert.match(component, /onPointerDown=\{handlePointerDown\}/);
  assert.match(component, /event\.detail !== 0/, "teclado e leitor de tela também gravam");
  assert.match(component, /audioBitsPerSecond: assistantVoiceBitsPerSecond/);
  assert.match(component, /new MediaRecorder\(stream/);
  assert.match(component, /assistantVoiceMaxDurationSeconds \* 1_000/);
  assert.match(component, /document\.visibilityState !== "hidden"/);
  assert.match(component, /streamRef\.current\?\.getTracks\(\)\.forEach\(\(track\) => track\.stop\(\)\)/);
  assert.match(component, /aria-label="Excluir gravação"/);
  assert.match(component, /aria-label="Enviar gravação"/);
  assert.match(component, /onBusyChange\(false\)/);
  assert.doesNotMatch(component, /sendAssistantMessage|handleSubmit|proposalToken|actions\/manual|actions\/supplier/);
});

test("o áudio transcrito vira mensagem comum e nunca confirma uma operação", () => {
  const component = read("components/assistant-voice-dictation.tsx");
  const home = read("components/assistant-home.tsx");

  assert.match(component, /fetch\("\/api\/assistant\/transcribe"/);
  assert.match(component, /onTranscriptRef\.current\(transcript\)/);
  assert.match(home, /<AssistantVoiceDictation/);
  assert.match(home, /!isVoiceBusy/);
  assert.doesNotMatch(component, /requestSubmit\(|sendAssistantMessage\(|sendSupplierOrderPhoto\(/);
  const sender = home.match(/function sendVoiceTranscript[\s\S]*?\n  }/)?.[0] ?? "";
  assert.match(sender, /sendAssistantMessage\(voiceMessage, undefined, true\)/);
  assert.doesNotMatch(sender, /Confirmation|proposalToken|\/actions\//);
});

test("a rota aceita somente um áudio permitido autenticado, sem payload operacional ou escrita", () => {
  const route = read("app/api/assistant/transcribe/route.ts");

  assert.match(route, /export async function POST/);
  assert.match(route, /export function GET\(\) \{\s+return new NextResponse\(null, \{ status: 204/);
  assert.match(route, /multipart\/form-data/);
  assert.match(route, /entries\.length !== 1/);
  assert.match(route, /entries\[0\]\?\.\[0\] !== "audio"/);
  assert.match(route, /assistantVoiceUploadFormat\(file.type\)/);
  assert.match(route, /validateAssistantVoiceAudio\(file.type, bytes\)/);
  assert.match(route, /supabase\.auth\.getClaims\(\)/);
  assert.match(route, /\.eq\("is_active", true\)/);
  assert.match(route, /takeAssistantVoiceTranscriptionSlot\(userId\)/);
  assert.match(route, /transcribeAssistantVoiceWithOpenAI\(/);
  assert.doesNotMatch(route, /proposalToken|rpcName|create_supplier_order|stock_|\.insert\(|\.update\(|\.delete\(/);
  const routeLogs = route.match(/console\.(?:info|warn)\([\s\S]*?\n    \}\);/g)?.join("\n") ?? "";
  assert.doesNotMatch(routeLogs, /base64|authorization|cookie|\btranscript\s*:/i);
});

test("o provider é OpenAI server-side sem Gemini, ferramentas ou retry", () => {
  const provider = read("lib/ai/assistant-voice-transcription.ts");
  assert.match(provider, /OPENAI_TRANSCRIPTION_MODEL/);
  assert.match(provider, /gpt-transcribe/);
  assert.match(provider, /audio\/transcriptions/);
  assert.match(provider, /body.append\("file", input.file\)/);
  assert.match(provider, /languages\[\]/);
  assert.match(provider, /keywords\[\]/);
  assert.match(provider, /assistantVoiceMaxTranscriptLength/);
  assert.doesNotMatch(provider, /Gemini|GEMINI_|GoogleGenAI|Interactions|base64|tools|NEXT_PUBLIC_/);
});

test("OpenAI HTTP 400/429/500 classificados sem inspecionar conteúdo bruto", async () => {
  for (const [status, code] of [[400, "PROVIDER_HTTP_400"], [429, "PROVIDER_RATE_LIMIT"], [500, "PROVIDER_SERVER"]]) {
    await assert.rejects(requestOpenAIMedia({ endpoint: "audio/transcriptions", model: "gpt-transcribe", body: new FormData(), budgetMs: 50, apiKey: "mock-only", fetcher: async () => new Response("PRIVATE_SENTINEL", { status }) }), error => error.internalCode === code && !JSON.stringify(error).includes("PRIVATE_SENTINEL"));
  }
});
test("diagnóstico de transporte OpenAI nunca incorpora segredo/mídia/mensagem arbitrária", async () => {
  await assert.rejects(requestOpenAIMedia({ endpoint: "audio/transcriptions", model: "gpt-transcribe", body: new FormData(), budgetMs: 50, apiKey: "mock-only", fetcher: async () => { throw Error("PRIVATE_SENTINEL Bearer forbidden"); } }), error => !JSON.stringify(error).includes("PRIVATE_SENTINEL") && !error.message.includes("Bearer"));
});
