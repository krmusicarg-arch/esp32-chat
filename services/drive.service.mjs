const EXECUTE = "https://backend.composio.dev/api/v3.1/tools/execute/GOOGLEDRIVE_FIND_FILE";
const STOP = new Set("a al con de del el en la las lo los me mi mis para por un una unos unas y que el buscame busca buscas buscar buscarme busques encontrame encontra encuentra encontrar mostrame mostra mostrar muestra decime dime lista listame listar tengo tenemos cuales cual donde esta estan hay ultimo ultima ultimos ultimas reciente recientes archivo archivos documento documentos documentacion drive google carpeta carpetas subi subidos guardados guardadas necesito podes tenes quiero pasas pasame ver".split(" "));
const fold = (s) => String(s).normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase();

export function isDriveRequest(question) {
  const n = fold(question);
  const action = /\b(?:busca|buscame|buscas|buscar|buscarme|busques|encontra|encontrame|encontrar|mostra|mostrame|mostrar|muestra|lista|listame|listar|donde|cuales|ultimos|ultimas|tengo|tenes|necesito|pasas|pasame|quiero ver)\b/.test(n);
  const explicit = /\b(?:google drive|drive)\b/.test(n);
  const docs = /\b(?:archivo|archivos|documento|documentos|documentacion|pdf|escrituras?|polizas?|certificados?|facturas?|presupuestos?|contratos?)\b/.test(n)
    || /\b(?:partidas?|actas?)\s+de\s+(?:nacimiento|matrimonio|defuncion)\b/.test(n);
  return action && (explicit || docs);
}

export function driveSearchTerms(question) {
  return [...new Set(String(question).toLowerCase().match(/[\p{L}\p{N}]+/gu) || [])]
    .filter(w => w.length > 1 && !STOP.has(fold(w))).slice(0, 5);
}

export function buildDriveQuery(question) {
  const terms = driveSearchTerms(question);
  const conditions = terms.map(word => {
    const variants = /^(partidas?|actas?)$/.test(word) ? [word.replace(/s$/, ""), word.replace(/s$/, "") + "s"] : [word];
    return "(" + variants.flatMap(v => ["name contains '" + v + "'", "fullText contains '" + v + "'"]).join(" or ") + ")";
  });
  return ["trashed = false", ...conditions].join(" and ");
}

export async function getDriveIntegration(supabase, memberId) {
  if (!supabase || !memberId) return null;
  const query = new URLSearchParams({
    select: "family_member_id,provider,composio_user_id,connected_account_id,active",
    family_member_id: "eq." + memberId, provider: "eq.google_drive", active: "eq.true", limit: "1",
  });
  return (await supabase.select("family_member_integrations", query))[0] || null;
}

export async function searchDriveFiles({ apiKey, integration, question, fetchImpl = fetch }) {
  if (!apiKey || !integration?.connected_account_id || !integration?.composio_user_id) {
    throw new Error("drive_not_connected");
  }
  const args = {
    q: buildDriveQuery(question), pageSize: 8,
    fields: "nextPageToken,files(id,name,mimeType,modifiedTime,webViewLink)",
  };
  // Drive sorts full-text queries by relevance. Sort only unfiltered listings.
  if (!driveSearchTerms(question).length) args.orderBy = "modifiedTime desc";
  const response = await fetchImpl(EXECUTE, {
    method: "POST", headers: { "x-api-key": apiKey, "content-type": "application/json" },
    body: JSON.stringify({
      connected_account_id: integration.connected_account_id,
      user_id: integration.composio_user_id, version: "latest", arguments: args,
    }),
    signal: AbortSignal.timeout(20000),
  });
  const payload = await response.json().catch(() => null);
  if (!response.ok || !payload || payload.successful === false || payload.error) throw new Error("drive_unavailable");
  const data = payload.data?.response_data ?? payload.data;
  if (!data || !Array.isArray(data.files)) throw new Error("drive_unavailable");
  return data.files.filter(f => typeof f?.id === "string" && /^[\w-]+$/.test(f.id) && typeof f.name === "string");
}

export function formatDriveFiles(files) {
  if (!files.length) return "No encontré archivos con esos datos. ¿Me decís otro nombre o alguna palabra del documento?";
  const lines = files.map(f => {
    const link = typeof f.webViewLink === "string" && /^https:\/\/(?:drive|docs)\.google\.com\//.test(f.webViewLink)
      ? f.webViewLink : "https://drive.google.com/open?id=" + encodeURIComponent(f.id);
    const date = f.modifiedTime && !Number.isNaN(Date.parse(f.modifiedTime))
      ? new Intl.DateTimeFormat("es-AR", { timeZone: "America/Argentina/Cordoba", day: "numeric", month: "short", year: "numeric" }).format(new Date(f.modifiedTime))
      : null;
    return "• " + f.name + (date ? " (modificado " + date + ")" : "") + "\n" + link;
  });
  return "Encontré estos archivos:\n" + lines.join("\n");
}

export async function answerDrive({ supabase, memberId, apiKey, question, fetchImpl = fetch }) {
  if (!supabase || !memberId || !apiKey) return "Google Drive todavía no está configurado para este integrante.";
  try {
    const integration = await getDriveIntegration(supabase, memberId);
    if (!integration) return "Este integrante todavía no tiene Google Drive conectado en Composio.";
    return formatDriveFiles(await searchDriveFiles({ apiKey, integration, question, fetchImpl }));
  } catch {
    return "No pude consultar Google Drive en este momento. Probá de nuevo más tarde.";
  }
}

