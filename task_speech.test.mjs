import test from "node:test";
import assert from "node:assert/strict";
import { taskSpeech, taskSpeechText, taskListChecksum } from "./lib/task_speech.mjs";

test("resume hasta tres tareas y normaliza espacios", () => {
  assert.equal(taskSpeechText([]), "No hay tareas pendientes.");
  const text = taskSpeechText([{description:" Pagar   gas "}, {description:"Llamar"}, {description:"Comprar"}, {description:"Otra"}]);
  assert.match(text, /Pagar gas/);
  assert.match(text, /Por último, Comprar/);
  assert.doesNotMatch(text, /Otra/);
});
test("devuelve audio y texto cuando el sintetizador responde", async () => {
  const result = await taskSpeech([{description:"Pagar gas"}], async () => Buffer.from("mp3"),
    {enabled:true, voice:"es-CO-GonzaloNeural", timeout:12000});
  assert.equal(Buffer.from(result.speechAudio, "base64").toString(), "mp3");
  assert.match(result.speechText, /Pagar gas/);
});
test("las tareas siguen disponibles si falla la voz", async () => {
  const result = await taskSpeech([], async () => { throw Error("offline"); }, {enabled:true, voice:"es-CO-GonzaloNeural"}, () => {});
  assert.equal(result.speechText, "No hay tareas pendientes.");
  assert.equal(result.speechAudio, undefined);
});

test("checksum estable con texto UTF-8", () => {
  assert.equal(taskListChecksum([{id:"1",description:"Pagar gas"},{id:"2",description:"Llamar a mamá"}]), "abc7377b");
  assert.notEqual(taskListChecksum([{id:"1",description:"Pagar luz"}]), taskListChecksum([{id:"1",description:"Pagar gas"}]));
});

test("usa la voz alternativa si falla la principal", async () => {
  const calls = [];
  const result = await taskSpeech([{description:"Pagar gas"}], async (_, voice) => {
    calls.push(voice);
    if (voice === "principal") throw Error("timeout");
    return Buffer.from("audio");
  }, {enabled:true, voice:"principal", alternateVoice:"alternativa", timeout:12000}, () => {});
  assert.deepEqual(calls, ["principal", "alternativa"]);
  assert.equal(result.speechStatus, "ready");
});
