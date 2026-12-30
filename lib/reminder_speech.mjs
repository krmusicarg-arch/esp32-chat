import { speechFromText, taskListChecksum } from "./task_speech.mjs";

export function reminderSignature(reminder) {
  if (!reminder) return [];
  return [{ id: reminder.id, description: [reminder.title || "", reminder.description || "", reminder.scheduledAt || ""].join("\n") }];
}

export function reminderSpeechText(reminder) {
  if (!reminder) return "No hay avisos familiares para las próximas 24 horas.";
  const clean = (value, limit) => String(value || "").replace(/\s+/g, " ").trim().slice(0, limit);
  const title = clean(reminder.title, 120) || "Aviso familiar";
  const description = clean(reminder.description, 280);
  let dateText = "";
  const date = new Date(reminder.scheduledAt);
  if (reminder.scheduledAt && !Number.isNaN(date.getTime())) {
    const zone = reminder.recurrenceTimezone || "America/Argentina/Cordoba";
    try {
      const day = new Intl.DateTimeFormat("es-AR", {timeZone: zone, weekday:"long", day:"numeric", month:"long"}).format(date);
      const time = new Intl.DateTimeFormat("es-AR", {timeZone: zone, hour:"numeric", minute:"2-digit", hourCycle:"h23"}).format(date);
      dateText = " Para el " + day + ", a las " + time + ".";
    } catch { /* Una zona desconocida no impide anunciar el aviso. */ }
  }
  return "Aviso familiar. " + title + "." + dateText + (description && description !== title ? " " + description + "." : "");
}

export async function respondReminders(res, url, reminders, respond, speak = speechFromText) {
  if (url.searchParams.get("voice") !== "1" || url.searchParams.get("format") !== "mp3")
    return respond(res, 200, {status:"ok", reminders});
  const index = Number(url.searchParams.get("index") || 0);
  if (!Number.isInteger(index) || index < 0 || (reminders.length && index >= reminders.length))
    return respond(res, 409, {status:"reminder_changed"});
  const reminder = reminders[index] || null;
  const voice = await speak(reminderSpeechText(reminder), undefined, undefined,
    (_, message) => console.info("[RemindersVoice]", message));
  if (!voice.speechAudio) return respond(res, 503, {status:"speech_unavailable"});
  const audio = Buffer.from(voice.speechAudio, "base64");
  res.writeHead(200, {"content-type":"audio/mpeg", "content-length":audio.length,
    "cache-control":"no-store", "x-task-list-checksum":taskListChecksum(reminderSignature(reminder))});
  res.end(audio);
}
