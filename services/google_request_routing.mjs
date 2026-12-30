function normalize(value) {
  return String(value || "").toLocaleLowerCase("es-AR").normalize("NFD")
    .replace(/\p{Diacritic}/gu, "").replace(/[^\p{Letter}\p{Number}]+/gu, " ").trim();
}

export function gmailRequestSignals(question) {
  const normalized = normalize(question);
  // Una etiqueta también puede pertenecer a Google Contacts.
  const mailboxCue = /\b(?:gmail|correos?|emails?|e mails?|mails?|bandeja|promociones|spam|inbox)\b/.test(normalized);
  const actionCue = /\b(?:busca|buscar|mostra|mostrame|mostrar|muestra|lee|lea|leeme|leer|leerme|revisa|revisar|llego|llegaron|recibi|recibidos|dice|dicen|resumi|resumime|clasifica|etiqueta|archiva|archivar|limpia|limpiar|papelera|redacta|prepara|borrador|envia|enviar|manda|mandar|responde|responder|elimina|eliminar|borra|borrar|cuantos|hay|tengo|lista|listame|listar|cuales|ultim[oa]s?|reciente[s]?|hoy)\b/.test(normalized);
  return { mailboxCue, actionCue, routeToGmail: mailboxCue && actionCue };
}

export function isGmailRequest(question) {
  return gmailRequestSignals(question).routeToGmail;
}
