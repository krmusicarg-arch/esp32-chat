const COMPOSIO_EXECUTE_BASE = "https://backend.composio.dev/api/v3.1/tools/execute";
const SEARCH_URL = `${COMPOSIO_EXECUTE_BASE}/GOOGLECONTACTS_SEARCH_CONTACTS`;
const LIST_URL = `${COMPOSIO_EXECUTE_BASE}/GOOGLECONTACTS_LIST_CONNECTIONS`;
const PERSON_FIELDS = "names,phoneNumbers,emailAddresses,organizations,birthdays";

const STOP = new Set(
  "a al con de del el en la las lo los me mi mis tu tus su sus para por un una unos unas y o que es son esta estan hay busca buscame buscas buscar buscarme busques encontra encontrame encontrar mostra mostrame mostrar muestra lista listame listar decime dime dame pasa pasame pasas cual cuales tengo tenemos tenes tengas tenga tengan tengamos necesito quiero ver guardado guardados guardada guardadas agendado agendados agendada agendadas registrado registrados registrada registradas cargado cargados cargada cargadas todos todas todo algun alguno alguna algunos algunas estos estas esos esas otro otra otros otras aparezca aparezcan contacto contactos google contacts agenda libreta directorio numero numeros telefono telefonos tel cel celular whatsapp mail mails email emails correo correos direccion direcciones cumpleanos nota notas dato datos info informacion"
    .split(" "),
);

const fold = (s) => String(s || "").normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase();

function singularizeTerm(word) {
  if (word.length <= 4) return word;
  if (/[áéíóú]s$/u.test(word)) return word;
  if (/ces$/u.test(word)) return word.slice(0, -3) + "z";
  if (/(?:or|ar|er|il|on)es$/u.test(word)) return word.slice(0, -2);
  if (/[aeo]s$/u.test(word)) return word.slice(0, -1);
  return word;
}

export function isContactsRequest(question) {
  const n = fold(question);
  const action = /\b(?:busca|buscame|buscas|buscar|buscarme|busques|encontra|encontrame|encontrar|mostra|mostrame|mostrar|muestra|lista|listame|listar|decime|dime|dame|pasa|pasame|pasas|cual|cuales|tenes|tengo|necesito|quiero ver|numero|telefono|tel|cel|celular|whatsapp|mail|email|correo|direccion)\b/.test(n);
  const explicit = /\b(?:google contacts|contacto|contactos|agenda de contactos|libreta de contactos)\b/.test(n);
  return action && explicit;
}

export function contactsSearchQuery(question) {
  const words = [...new Set(String(question || "").toLowerCase().match(/[\p{L}\p{N}]+/gu) || [])]
    .filter((w) => w.length > 1 && !STOP.has(fold(w)))
    .map(singularizeTerm)
    .slice(0, 5);
  return words.join(" ");
}

export async function getContactsIntegration(supabase, memberId) {
  if (!supabase || !memberId) return null;
  const query = new URLSearchParams({
    select: "family_member_id,provider,composio_user_id,connected_account_id,active",
    family_member_id: "eq." + memberId,
    provider: "eq.google_contacts",
    active: "eq.true",
    limit: "1",
  });
  return (await supabase.select("family_member_integrations", query))[0] || null;
}

function extractPeople(data, isSearch) {
  if (!data || typeof data !== "object") return [];
  if (isSearch && Array.isArray(data.results)) {
    return data.results.map((item) => item?.person || item).filter((p) => p && typeof p === "object");
  }
  if (Array.isArray(data.connections)) {
    return data.connections.filter((p) => p && typeof p === "object");
  }
  if (Array.isArray(data.people)) {
    return data.people.filter((p) => p && typeof p === "object");
  }
  return [];
}

export async function searchGoogleContacts({ apiKey, integration, question, fetchImpl = fetch }) {
  if (!apiKey || !integration?.connected_account_id || !integration?.composio_user_id) {
    throw new Error("contacts_not_connected");
  }
  const query = contactsSearchQuery(question);
  const isSearch = Boolean(query);
  const url = isSearch ? SEARCH_URL : LIST_URL;
  const args = isSearch
    ? { query, page_size: 8, read_mask: PERSON_FIELDS }
    : { page_size: 10, person_fields: PERSON_FIELDS };

  const response = await fetchImpl(url, {
    method: "POST",
    headers: { "x-api-key": apiKey, "content-type": "application/json" },
    body: JSON.stringify({
      connected_account_id: integration.connected_account_id,
      user_id: integration.composio_user_id,
      version: "latest",
      arguments: args,
    }),
    signal: AbortSignal.timeout(20000),
  });
  const payload = await response.json().catch(() => null);
  if (!response.ok || !payload || payload.successful === false || payload.error) {
    const error = new Error("contacts_unavailable");
    error.status = response.status;
    throw error;
  }
  const data = payload.data?.response_data ?? payload.data;
  return extractPeople(data, isSearch);
}

function uniqueValues(items) {
  return [...new Set(
    (Array.isArray(items) ? items : [])
      .map((item) => (typeof item?.value === "string" ? item.value.trim() : ""))
      .filter(Boolean),
  )];
}

function formatBirthday(birthdays) {
  const date = Array.isArray(birthdays) ? birthdays.find((b) => b?.date?.day && b?.date?.month)?.date : null;
  if (!date) return null;
  const d = String(date.day).padStart(2, "0");
  const m = String(date.month).padStart(2, "0");
  return date.year ? `${d}/${m}/${date.year}` : `${d}/${m}`;
}

export function formatContacts(people) {
  if (!people.length) {
    return "No encontré contactos con esos datos. ¿Me decís otro nombre o apellido?";
  }
  const lines = people.map((person) => {
    const name = person?.names?.find((n) => n?.displayName)?.displayName?.trim() || "Sin nombre";
    const orgEntry = person?.organizations?.find((o) => o?.name || o?.title);
    const orgParts = [orgEntry?.name?.trim(), orgEntry?.title?.trim()].filter(Boolean);
    const org = orgParts.length ? [...new Set(orgParts)].join(" - ") : null;
    const phones = uniqueValues(person?.phoneNumbers);
    const emails = uniqueValues(person?.emailAddresses);
    const birthday = formatBirthday(person?.birthdays);
    const details = [];
    if (org) details.push(org);
    if (phones.length) details.push("Tel: " + phones.join(" / "));
    if (emails.length) details.push("Email: " + emails.join(" / "));
    if (birthday) details.push("Cumple: " + birthday);
    return "• " + name + (details.length ? " — " + details.join(" | ") : "");
  });
  return "Encontré estos contactos:\n" + lines.join("\n");
}

export async function answerContacts({ supabase, memberId, apiKey, question, fetchImpl = fetch }) {
  if (!supabase || !memberId || !apiKey) {
    return "Google Contacts todavía no está configurado para este integrante.";
  }
  try {
    const integration = await getContactsIntegration(supabase, memberId);
    if (!integration) {
      return "Este integrante todavía no tiene Google Contacts conectado en Composio.";
    }
    const people = await searchGoogleContacts({ apiKey, integration, question, fetchImpl });
    return formatContacts(people);
  } catch (error) {
    console.error("[Contacts] lookup failed:", JSON.stringify({
      code: error?.message || "contacts_unavailable",
      ...(Number.isInteger(error?.status) ? { status: error.status } : {}),
    }));
    return "No pude consultar Google Contacts en este momento. Probá de nuevo más tarde.";
  }
}
