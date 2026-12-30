import { edgeTtsConfig, synthesize } from "./tts_controller.mjs";

export function taskSpeechText(tasks) {
  if (!tasks.length) return "No hay tareas pendientes.";
  const titles = tasks.slice(0, 3).map(t => String(t.description || "Tarea sin titulo")
    .replace(/\s+/g, " ").trim().slice(0, 85));
  if (titles.length === 1) return "Hay una tarea pendiente en el tablero familiar. " + titles[0] + ".";
  const intro = titles.length === 1 ? "Tenés una tarea pendiente."
    : `Estas son las primeras ${titles.length} tareas pendientes.`;
  return intro + " " + titles.map((t, i) => ["Primero", "Después", "Por último"][i] + ", " + t + ".").join(" ");
}

export async function taskSpeech(tasks, synth = synthesize, settings = edgeTtsConfig()) {
  const text = taskSpeechText(tasks);
  if (!settings.enabled) return { speechText: text, speechStatus: "disabled" };
  try {
    const audio = await synth(text, settings.voice, settings, settings.timeout);
    if (!audio.length || audio.length > 400000) return { speechText: text, speechStatus: "invalid_audio" };
    return { speechText: text, speechStatus: "ready", speechAudio: audio.toString("base64") };
  } catch {
    return { speechText: text, speechStatus: "unavailable" };
  }
}
