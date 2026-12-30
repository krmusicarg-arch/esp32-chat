import { edgeTtsConfig, synthesize } from "./tts_controller.mjs";

export function taskListChecksum(tasks) {
  let signature = "";
  for (const task of tasks) {
    const id = String(task.id || "");
    const title = String(task.description || "");
    signature += Buffer.byteLength(id) + ":" + id + Buffer.byteLength(title) + ":" + title;
  }
  let hash = 2166136261;
  for (const byte of Buffer.from(signature)) hash = Math.imul(hash ^ byte, 16777619) >>> 0;
  return hash.toString(16).padStart(8, "0");
}

export function taskSpeechText(tasks) {
  if (!tasks.length) return "No hay tareas pendientes.";
  const titles = tasks.slice(0, 3).map(t => String(t.description || "Tarea sin titulo")
    .replace(/\s+/g, " ").trim().slice(0, 85));
  if (titles.length === 1) return "Hay una tarea pendiente en el tablero familiar. " + titles[0] + ".";
  const intro = titles.length === 1 ? "Tenés una tarea pendiente."
    : `Estas son las primeras ${titles.length} tareas pendientes.`;
  return intro + " " + titles.map((t, i) => ["Primero", "Después", "Por último"][i] + ", " + t + ".").join(" ");
}

function failureReason(error) {
  const message = String(error?.message || "");
  if (error?.code === "ENOTFOUND" || error?.code === "EAI_AGAIN") return "dns";
  if (/timeout|timed out/i.test(message)) return "timeout";
  if (/403|401|429|unexpected server response/i.test(message)) return "edge_rejected";
  if (/websocket|socket|ECONNRESET/i.test(message)) return "connection";
  return "edge_error";
}

export async function speechFromText(text, synth = synthesize, settings = edgeTtsConfig(), log = console.info) {
  if (!settings.enabled) return { speechText: text, speechStatus: "disabled" };
  const started = Date.now();
  const budget = settings.timeout || 12000;
  const voices = [...new Set([settings.voice, settings.alternateVoice].filter(Boolean))];
  let reason = "edge_error";
  let attempts = 0;
  for (const voice of voices) {
    const remaining = budget - (Date.now() - started);
    if (remaining < 500) { reason = "timeout"; break; }
    const timeout = voice === voices[0] && voices.length > 1 ? Math.max(500, Math.floor(remaining * 0.65)) : remaining;
    attempts++;
    try {
      const audio = await synth(text, voice, settings, timeout);
      if (!audio.length || audio.length > 400000) { reason = "invalid_audio"; continue; }
      return { speechText: text, speechStatus: "ready", speechAudio: audio.toString("base64") };
    } catch (error) { reason = failureReason(error); }
  }
  log("[TasksVoice]", JSON.stringify({ reason, attempts, elapsedMs: Date.now() - started }));
  return { speechText: text, speechStatus: "unavailable", speechReason: reason };
}

export async function taskSpeech(tasks, synth = synthesize, settings = edgeTtsConfig(), log = console.info) {
  return speechFromText(taskSpeechText(tasks), synth, settings, log);
}
