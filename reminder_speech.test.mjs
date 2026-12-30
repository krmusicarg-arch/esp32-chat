import test from "node:test";
import assert from "node:assert/strict";
import { reminderSpeechText, reminderSignature, respondReminders } from "./lib/reminder_speech.mjs";
import { taskListChecksum } from "./lib/task_speech.mjs";
const reminder = {id:"abc", title:"Turno médico", description:"Llevar estudios",
  scheduledAt:"2026-12-25T15:30:00Z", recurrenceTimezone:"America/Argentina/Cordoba"};
test("anuncia título, horario local y descripción", () => {
  const text = reminderSpeechText(reminder);
  assert.match(text, /Turno médico/);
  assert.match(text, /12:30/);
  assert.match(text, /Llevar estudios/);
  assert.match(reminderSpeechText(null), /No hay avisos/);
});
test("entrega MP3 y checksum del aviso seleccionado", async () => {
  let headers, body;
  const res = {writeHead(status, h) {assert.equal(status, 200); headers = h;}, end(b) {body = b;}};
  await respondReminders(res, new URL("https://example.test/reminders?voice=1&format=mp3&index=0"),
    [reminder], () => assert.fail("respuesta JSON inesperada"),
    async text => {assert.match(text, /Turno médico/); return {speechAudio:Buffer.from("mp3").toString("base64")};});
  assert.equal(headers["content-type"], "audio/mpeg");
  assert.equal(headers["x-task-list-checksum"], taskListChecksum(reminderSignature(reminder)));
  assert.equal(body.toString(), "mp3");
});
test("la lista normal no solicita voz", async () => {
  let payload;
  await respondReminders({}, new URL("https://example.test/reminders"), [reminder],
    (_, status, data) => {assert.equal(status, 200); payload = data;},
    () => assert.fail("no debe sintetizar"));
  assert.equal(payload.reminders[0].id, "abc");
});
