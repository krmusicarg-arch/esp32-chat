import test from "node:test";
import assert from "node:assert/strict";
import { isGmailRequest } from "./services/google_request_routing.mjs";
import { isContactsRequest } from "./services/contacts.service.mjs";

test("las etiquetas de contactos no se envían a Gmail", () => {
  for (const q of [
    "Mostrame los contactos de la etiqueta Familia",
    "Buscá los contactos de Familia",
    "Mostrame la etiqueta Familia",
  ]) {
    assert.equal(isGmailRequest(q), false, q);
    assert.equal(isContactsRequest(q), true, q);
  }
});
test("las consultas de correos siguen usando Gmail", () => {
  for (const q of [
    "Mostrame los correos de la etiqueta Familia",
    "Listá los mails de Gmail",
    "Etiquetá los correos de Familia",
  ]) assert.equal(isGmailRequest(q), true, q);
});
