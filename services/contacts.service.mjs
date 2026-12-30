const COMPOSIO_EXECUTE_BASE = "https://backend.composio.dev/api/v3.1/tools/execute";
const SEARCH_URL = `${COMPOSIO_EXECUTE_BASE}/GOOGLECONTACTS_SEARCH_CONTACTS`;
const LIST_URL = `${COMPOSIO_EXECUTE_BASE}/GOOGLECONTACTS_LIST_CONNECTIONS`;
const GROUPS_URL = `${COMPOSIO_EXECUTE_BASE}/GOOGLECONTACTS_LIST_CONTACT_GROUPS`;
const PERSON_FIELDS = "names,phoneNumbers,emailAddresses,birthdays,nicknames";
const GROUP_PERSON_FIELDS = PERSON_FIELDS + ",memberships";

const STOP = new Set(
  "a al con de del el en la las lo los me mi mis tu tus su sus para por un una unos unas y o que es son esta estan hay busca buscame buscas buscar buscarme busques encontra encontrame encontrar mostra mostrame mostrar muestra lista listame listar decime dime dame pasa pasame pasas cual cuales tengo tenemos tenes tengas tenga tengan tengamos necesito quiero ver guardado guardados guardada guardadas agendado agendados agendada agendadas registrado registrados registrada registradas cargado cargados cargada cargadas todos todas todo algun alguno alguna algunos algunas estos estas esos esas otro otra otros otras aparezca aparezcan contacto contactos google contacts agenda libreta directorio numero numeros telefono telefonos tel cel celular whatsapp mail mails email emails correo correos direccion direcciones cumpleanos nota notas dato datos info informacion"
    .split(" "),
);

const fold = (s) => String(s || "").normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase();

function singularizeTerm(word) {
  // Personal names such as Carlos and Lucas must remain unchanged.
  if (!/^(?:m[eé]dicos|pediatras|doctores|dentistas|abogados|electricistas|plomeros|profesores|ingenieros)$/u.test(word)) return word;
  if (word.length <= 4) return word;
  if (/[áéíóú]s$/u.test(word)) return word;
  if (/ces$/u.test(word)) return word.slice(0, -3) + "z";
  if (/(?:or|ar|er|il|on)es$/u.test(word)) return word.slice(0, -2);
  if (/[aeo]s$/u.test(word)) return word.slice(0, -1);
  return word;
}

export function isContactsRequest(question) {
  const n = fold(question);
  const action = /\b(?:busca|buscame|buscas|buscar|buscarme|busques|encontra|encontrame|encontrar|mostra|mostrame|mostrar|muestra|lista|listame|listar|decime|dime|dame|pasa|pasame|pasas|cual|cuales|tenes|tengo|necesito|quiero ver|numero|telefono|tel|cel|celular|whatsapp|mail|email|correo|direccion)\b/.test(n)
    || (/\bque etiquetas\b/.test(n) && /\b(?:contactos|google contacts)\b/.test(n));
  const explicit = /\b(?:google contacts|contacto|contactos|agenda de contactos|libreta de contactos)\b/.test(n);
  const label = /\b(?:etiqueta|grupo)\s+(?:de\s+)?[\p{L}\p{N}]+/u.test(n);
  const mailOrDrive = /\b(?:gmail|correos?|emails?|mails?|bandeja|drive|inbox|spam)\b/.test(n);
  return action && (explicit || (label && !mailOrDrive));
}

export function contactsSearchQuery(question) {
  const words = [...new Set(String(question || "").toLowerCase().match(/[\p{L}\p{N}]+/gu) || [])]
    .filter((w) => w.length > 1 && !STOP.has(fold(w))
      && !/^(?:etiqueta|etiquetas|etiquetados|etiquetadas|etiquetado|etiquetada|grupo|grupos|label|labels|como|pertenecen|pertenece)$/u.test(fold(w)))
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
  if (!Array.isArray(data.results) && !Array.isArray(data.connections) && !Array.isArray(data.people)) {
    const nested = data.response_data ?? data.data ?? data.response ?? data.result ?? data.body;
    if (nested && nested !== data) return extractPeople(nested, isSearch);
  }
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

function normalizeMatch(value) {
  return fold(value).replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}
function editDistance(a, b) {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) {
      next[j] = Math.min(next[j - 1] + 1, row[j] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    row = next;
  }
  return row[b.length];
}
function contactWords(person) {
  const values = [
    ...(person?.names || []).flatMap(n => [n.displayName, n.givenName, n.familyName, n.middleName]),
    ...(person?.nicknames || []).map(n => n.value),
    ...(person?.emailAddresses || []).map(n => n.value),
    ...(person?.phoneNumbers || []).map(n => n.value),
  ];
  return [...new Set(values.flatMap(v => normalizeMatch(v || "").split(" ")).filter(Boolean))];
}
function wordScore(query, word) {
  if (query === word) return 4;
  if (word.startsWith(query)) return 3;
  if (query.length >= 3 && word.includes(query)) return 2.5;
  const maxEdits = query.length >= 7 ? 2 : query.length >= 4 ? 1 : 0;
  if (maxEdits && Math.abs(query.length - word.length) <= maxEdits
      && editDistance(query, word) <= maxEdits) return 2;
  return 0;
}
export function rankContacts(people, query) {
  const terms = normalizeMatch(query).split(" ").filter(Boolean);
  return people.map(person => {
    const words = contactWords(person);
    const scores = terms.map(term => Math.max(0, ...words.map(word => wordScore(term, word))));
    return { person, matched: scores.filter(Boolean).length, total: terms.length,
      score: scores.reduce((a, b) => a + b, 0) };
  }).filter(item => item.matched > 0)
    .sort((a, b) => b.matched - a.matched || b.score - a.score);
}

export function belongsToContactGroup(person, resourceName) {
  return (person?.memberships || []).some(m =>
    (m?.contactGroupMembership?.contactGroupResourceName
      || m?.contact_group_membership?.contact_group_resource_name
      || m?.contactGroupMembership?.contact_group_resource_name
      || m?.contact_group_membership?.contactGroupResourceName) === resourceName);
}

function contactGroupsPage(payload) {
  let data = payload;
  for (let depth = 0; depth < 6 && data && typeof data === "object"; depth++) {
    if (Array.isArray(data)) return {groups:data};
    const groups = data.contactGroups ?? data.contact_groups;
    if (Array.isArray(groups)) return {groups, next:data.nextPageToken || data.next_page_token};
    const nested = data.response_data ?? data.data ?? data.response ?? data.result ?? data.body;
    if (nested === undefined) {
      if (Object.keys(data).length === 0 || data.totalSize === 0 || data.total_size === 0)
        return {groups:[]};
      throw Error("contacts_unavailable");
    }
    data = nested;
  }
  throw Error("contacts_unavailable");
}
const groupNameOf = group => group?.formattedName || group?.formatted_name || group?.name || "";
const groupResourceOf = group => group?.resourceName || group?.resource_name;

export async function searchGoogleContacts({ apiKey, integration, question, fetchImpl = fetch, onGroup = () => {}, onGroups = () => {} }) {
  if (!apiKey || !integration?.connected_account_id || !integration?.composio_user_id) {
    throw new Error("contacts_not_connected");
  }
  const query = contactsSearchQuery(question);
  const listGroups = /\b(?:etiquetas|grupos)\b/.test(fold(question)) && !query;
  const signal = AbortSignal.timeout(18000);
  async function call(url, args) {
    const response = await fetchImpl(url, {
      method: "POST", headers: { "x-api-key": apiKey, "content-type": "application/json" },
      body: JSON.stringify({ connected_account_id: integration.connected_account_id,
        user_id: integration.composio_user_id, version: "latest", arguments: args }),
      signal,
    });
    const payload = await response.json().catch(() => null);
    if (!response.ok || !payload || payload.successful === false || payload.error) {
      const error = new Error("contacts_unavailable");
      error.status = response.status;
      throw error;
    }
    return payload.data?.response_data ?? payload.data;
  }
  if (!query && !listGroups) {
    return extractPeople(await call(LIST_URL, { page_size: 10, person_fields: PERSON_FIELDS }), false);
  }
  // Google labels are contact groups. Resolve the label name to its resource
  // name, then read memberships across all contact pages.
  const explicitGroup = /\b(?:etiqueta|etiquetas|etiquetados|etiquetadas|etiquetado|etiquetada|grupo|grupos|label|labels)\b/.test(fold(question));
  let groups = [], groupToken, groupError;
  const groupTokens = new Set();
  try {
    do {
      const data = contactGroupsPage(await call(GROUPS_URL, { page_size: 1000, group_fields:"metadata,groupType,memberCount,name", ...(groupToken ? { page_token: groupToken } : {}) }));
      groups.push(...data.groups.filter(g => !g?.metadata?.deleted));
      groupToken = data.next;
      if (groupToken && groupTokens.has(groupToken)) throw Error("contacts_unavailable");
      if (groupToken) groupTokens.add(groupToken);
    } while (groupToken);
  } catch (error) { groupError = error; }
  if (groupError && explicitGroup) throw groupError;
  if (listGroups) {
    onGroups([...new Set(groups.map(groupNameOf).filter(Boolean))]);
    return [];
  }
  const group = !groupError && groups.find(g =>
    [g?.name, g?.formattedName, g?.formatted_name].some(n => n && normalizeMatch(n) === normalizeMatch(query)));
  const resourceName = group && groupResourceOf(group);
  if (resourceName) {
    onGroup(groupNameOf(group));
    const members = [], tokens = new Set();
    let pageToken;
    do {
      const data = await call(LIST_URL, { page_size: 1000, person_fields: GROUP_PERSON_FIELDS,
        ...(pageToken ? { page_token: pageToken } : {}) });
      if (!data || typeof data !== "object") throw Error("contacts_unavailable");
      members.push(...extractPeople(data, false).filter(p => belongsToContactGroup(p, resourceName)));
      pageToken = data.nextPageToken || data.next_page_token;
      if (pageToken && tokens.has(pageToken)) throw Error("contacts_unavailable");
      if (pageToken) tokens.add(pageToken);
    } while (pageToken);
    return members;
  }
  if (explicitGroup) {
    const error = Error("contact_group_not_found");
    error.groupNames = [...new Set(groups.map(groupNameOf).filter(Boolean))].slice(0,12);
    throw error;
  }
  let people = [];
  try {
    people = extractPeople(await call(SEARCH_URL, { query, page_size: 30, read_mask: PERSON_FIELDS }), true);
  } catch {
    // A paginated list can still work when the search cache is unavailable.
  }
  let ranked = rankContacts(people, query);
  if (ranked.some(item => item.matched === item.total)) {
    return ranked.filter(item => item.matched === item.total).slice(0, 8).map(item => item.person);
  }
  const seen = new Set(), collected = [];
  function add(items) {
    for (const person of items) {
      const key = person.resourceName || JSON.stringify(person);
      if (!seen.has(key)) { seen.add(key); collected.push(person); }
    }
  }
  add(people);
  let pageToken;
  const tokens = new Set();
  for (let page = 0; page < 6; page++) {
    let data;
    try {
      data = await call(LIST_URL, { page_size: 500, person_fields: PERSON_FIELDS,
        ...(pageToken ? { page_token: pageToken } : {}) });
    } catch (error) {
      if (!collected.length) throw error;
      break;
    }
    add(extractPeople(data, false));
    pageToken = data?.nextPageToken || data?.next_page_token;
    if (!pageToken || tokens.has(pageToken)) break;
    tokens.add(pageToken);
  }
  ranked = rankContacts(collected, query);
  const complete = ranked.filter(item => item.matched === item.total);
  return (complete.length ? complete : ranked).slice(0, 8).map(item => item.person);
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

function contactName(person) {
  const n = person?.names?.find(n => n.displayName || n.givenName || n.familyName);
  return n?.displayName?.trim() || [n?.givenName, n?.familyName].filter(Boolean).join(" ").trim() || "Sin nombre";
}

function exactContactName(person, query) {
  const key = normalizeMatch(query);
  if (!key) return false;
  return (person?.names || []).some(n => [
    n.displayName, [n.givenName, n.familyName].filter(Boolean).join(" "),
  ].some(name => name && normalizeMatch(name) === key));
}

function formatContactNames(people) {
  if (!people.length) return "No encontré contactos con esos datos. ¿Me decís otro nombre o apellido?";
  return "Encontré estos nombres:\n" + people.map(p => "• " + contactName(p)).join("\n")
    + "\nPedime los datos con el nombre completo.";
}

export function formatContacts(people) {
  if (!people.length) {
    return "No encontré contactos con esos datos. ¿Me decís otro nombre o apellido?";
  }
  const lines = people.map((person) => {
    const name = contactName(person);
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
    let groupName, groupNames;
    const people = await searchGoogleContacts({ apiKey, integration, question, fetchImpl,
      onGroup:name => { groupName = name; }, onGroups:names => { groupNames = names; } });
    if (groupNames) return groupNames.length
      ? "Etiquetas de Google Contacts de la cuenta conectada:\n" + groupNames.map(n => "• " + n).join("\n")
      : "Google Contacts no devolvió etiquetas para la cuenta conectada.";
    if (groupName) return people.length
      ? "Contactos de la etiqueta " + groupName + ":\n" + formatContactNames(people)
      : "La etiqueta " + groupName + " no tiene contactos.";
    const query = contactsSearchQuery(question);
    const exact = people.filter(p => exactContactName(p, query));
    if (exact.length === 1) return formatContacts(exact);
    return formatContactNames(exact.length > 1 ? exact : people);
  } catch (error) {
    if (error?.message === "contact_group_not_found")
      return error.groupNames?.length
        ? "No encontré esa etiqueta en la cuenta de Google Contacts conectada. Etiquetas disponibles: " + error.groupNames.join(", ") + "."
        : "La cuenta de Google Contacts conectada no devolvió etiquetas. Revisá qué cuenta está vinculada en Composio.";
    console.error("[Contacts] lookup failed:", JSON.stringify({
      code: error?.message || "contacts_unavailable",
      ...(Number.isInteger(error?.status) ? { status: error.status } : {}),
    }));
    return "No pude consultar Google Contacts en este momento. Probá de nuevo más tarde.";
  }
}
