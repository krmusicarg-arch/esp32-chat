import test from "node:test";
import assert from "node:assert/strict";
import { taskSpeech, taskSpeechText } from "./lib/task_speech.mjs";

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
  const result = await taskSpeech([], async () => { throw Error("offline"); }, {enabled:true});
  assert.equal(result.speechText, "No hay tareas pendientes.");
  assert.equal(result.speechAudio, undefined);
});
