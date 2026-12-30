import { getContactsIntegration } from "./contacts.service.mjs";
import { foldBirthday, isBirthdayRequest } from "./birthday_terms.mjs";

const BASE = "https://backend.composio.dev/api/v3.1/tools/execute/";
const FIELDS = "names,birthdays,metadata";
const MONTHS = ["enero","febrero","marzo","abril","mayo","junio","julio","agosto","septiembre","octubre","noviembre","diciembre"];
const nameKey = s => foldBirthday(s).replace(/[^\p{L}\p{N}]+/gu, " ").trim();
const displayName = p => p?.names?.find(n => n.displayName)?.displayName
  || p?.names?.find(n => n.givenName)?.givenName || "";
export function birthdayDate(person) {
  const d = person?.birthdays?.find(b => b?.date?.month && b?.date?.day)?.date;
  return d ? {day:Number(d.day), month:Number(d.month), ...(d.year ? {year:Number(d.year)} : {})} : null;
}
export function parseBirthdayDate(value) {
  const s = foldBirthday(value);
  let day, month, year;
  const iso = s.match(/\b(\d{4})-(\d{2})-(\d{2})\b/);
  const numeric = s.match(/\b(\d{1,2})[/.](\d{1,2})(?:[/.](\d{4}))?\b/);
  const words = s.match(/\b(\d{1,2})\s+de\s+(enero|febrero|marzo|abril|mayo|junio|julio|agosto|septiembre|setiembre|octubre|noviembre|diciembre)(?:\s+(?:de|del)\s+(\d{4}))?\b/);
  if (iso) [,year,month,day] = iso;
  else if (numeric) [,day,month,year] = numeric;
  else if (words) { day = words[1]; month = MONTHS.indexOf(words[2].replace("setiembre","septiembre")) + 1; year = words[3]; }
  else return null;
  day = Number(day); month = Number(month); year = year ? Number(year) : undefined;
  if (year && (year < 1900 || year > 2100)) return null;
  const check = new Date(Date.UTC(year || 2000, month - 1, day));
  if (check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) return null;
  return {day, month, ...(year ? {year} : {})};
}
export function birthdayIntent(question) {
  if (!isBirthdayRequest(question)) return null;
  const s = foldBirthday(question).replace(/[¿?¡!,;]+/g, " ").trim();
  const date = parseBirthdayDate(s);
  const explicitWrite = /\b(?:anota|anotar|registra|registrar|guarda|guardar|actualiza|actualizar|cambia|crear|crea|agrega|agregar)\b/.test(s);
  const query = /\b(?:cuando|que dia|quien|quienes|cuales|cual|lista|listame|mostrame|mostrar|consultar|proximos|proximas|este mes|esta semana|quiero saber|es cierto|confirmame)\b/.test(s)
    || (/[¿?]/.test(question) && !explicitWrite);
  const createContact = /\b(?:crea|crear|creame|agrega|agregar)\s+(?:el\s+)?contacto\b/.test(s);
  const write = Boolean(date && !query && /\b(?:cumple|cumplen|cumpleanos|nacio|nacimiento)\b/.test(s));
  let name = "";
  let m = s.match(/\b(?:cumpleanos|cumple|fecha de nacimiento)\s+de\s+(.+?)(?=\s+(?:es|sera|fue|para|el|con|cumple)\b|$)/);
  if (!m) m = s.match(/\b(?:cuando|que dia)\s+(?:cumple(?:anos)?|nacio)\s+(.+?)(?=\s+el\b|$)/);
  if (!m) m = s.match(/(?:^|\b(?:robertito|anota|anotar|registra|registrar|guarda|guardar|actualiza|cambia))\s*(.+?)\s+(?:cumple(?:\s+anos)?|nacio)\s+(?:el|un)\b/);
  if (!m && createContact) m = s.match(/\bcontacto\s+(.+?)\s+(?:con|que)\b/);
  if (m) name = m[1].replace(/^(?:el|la|al|a)\s+/, "").trim();
  if (name) {
    const original = String(question).normalize("NFC");
    const at = foldBirthday(original).indexOf(name);
    if (at >= 0) name = original.slice(at, at + name.length);
  }
  if (name && (/^(?:este mes|esta semana|hoy|manana|todos|todas|quien|quienes)$/.test(nameKey(name))
      || MONTHS.includes(nameKey(name)))) name = "";
  let period = null;
  if (/\bhoy\b/.test(s)) period = "today";
  else if (/\bmanana\b/.test(s)) period = "tomorrow";
  else if (/\b(?:esta semana|proximos 7 dias|proximos siete dias)\b/.test(s)) period = "week";
  else if (/\beste mes\b/.test(s)) period = "month";
  const month = MONTHS.findIndex(m => new RegExp("\\b" + m + "\\b").test(s));
  return {kind:write ? "write" : "query", name, date, createContact, period, month:month >= 0 ? month + 1 : null};
}
async function execute({apiKey, integration, slug, args, fetchImpl}) {
  if (!apiKey || !integration?.connected_account_id || !integration?.composio_user_id) throw Error("not_connected");
  const response = await fetchImpl(BASE + slug, {method:"POST",
    headers:{"x-api-key":apiKey, "content-type":"application/json"},
    body:JSON.stringify({connected_account_id:integration.connected_account_id,
      user_id:integration.composio_user_id, version:"latest", arguments:args}),
    signal:AbortSignal.timeout(18000)});
  const payload = await response.json().catch(() => null);
  if (!response.ok || !payload || payload.successful === false || payload.error) throw Error("contacts_unavailable");
  return payload.data?.response_data ?? payload.data;
}
export async function listBirthdayContacts(ctx) {
  const people = [], seen = new Set();
  let token;
  for (let page = 0; page < 20; page++) {
    const data = await execute({...ctx, slug:"GOOGLECONTACTS_LIST_CONNECTIONS",
      args:{page_size:1000, person_fields:FIELDS, ...(token ? {page_token:token} : {})}});
    if (!data || typeof data !== "object") throw Error("contacts_unavailable");
    if (!Array.isArray(data.connections) && !Array.isArray(data.people)
        && Object.keys(data).length > 0) throw Error("contacts_unavailable");
    people.push(...(data.connections || data.people || []));
    token = data.nextPageToken || data.next_page_token;
    if (!token) return people;
    if (seen.has(token)) break;
    seen.add(token);
  }
  throw Error("contacts_incomplete");
}
export function matchBirthdayNames(people, name) {
  const key = nameKey(name);
  if (!key) return [];
  const exact = people.filter(p => nameKey(displayName(p)) === key);
  if (exact.length) return exact;
  const words = key.split(" ");
  return people.filter(p => {
    const tokens = nameKey(displayName(p)).split(" ");
    return words.every(w => tokens.includes(w));
  });
}
export function localDay(now, timeZone = "America/Argentina/Cordoba") {
  const parts = new Intl.DateTimeFormat("en-CA", {timeZone, year:"numeric",month:"numeric",day:"numeric"}).formatToParts(now);
  const n = type => Number(parts.find(p => p.type === type).value);
  return new Date(Date.UTC(n("year"), n("month") - 1, n("day")));
}
export function upcomingBirthdays(people, {now = new Date(), timeZone, period, month, date} = {}) {
  const today = localDay(now, timeZone);
  const addDays = n => new Date(today.getTime() + n * 86400000);
  const rows = [];
  for (const person of people) {
    const d = birthdayDate(person), name = displayName(person);
    if (!d || !name || !parseBirthdayDate(String(d.day) + "/" + d.month + (d.year ? "/" + d.year : ""))) continue;
    if (month && d.month !== month) continue;
    if (date && (d.day !== date.day || d.month !== date.month)) continue;
    if (period === "today" && (d.day !== today.getUTCDate() || d.month !== today.getUTCMonth()+1)) continue;
    if (period === "tomorrow" && (d.day !== addDays(1).getUTCDate() || d.month !== addDays(1).getUTCMonth()+1)) continue;
    if (period === "month" && d.month !== today.getUTCMonth()+1) continue;
    let next;
    for (let year = today.getUTCFullYear(); year <= today.getUTCFullYear()+8; year++) {
      const candidate = new Date(Date.UTC(year, d.month-1, d.day));
      if (candidate.getUTCMonth() === d.month-1 && candidate >= today) { next = candidate; break; }
    }
    if (!next || (period === "week" && next >= addDays(7))) continue;
    rows.push({name, ...d, next:next.toISOString().slice(0,10)});
  }
  return rows.sort((a,b) => a.next.localeCompare(b.next) || a.name.localeCompare(b.name, "es"));
}
export function formatBirthdayDate(d) {
  return String(d.day) + " de " + MONTHS[d.month-1] + (d.year ? " de " + d.year : "");
}
export async function saveGoogleBirthday(ctx, {name, date, createContact = false}) {
  const people = await listBirthdayContacts(ctx);
  const matches = matchBirthdayNames(people, name);
  if (matches.length > 1) return {status:"ambiguous", names:matches.map(displayName).slice(0,8)};
  const birthdays = [{date}];
  if (!matches.length) {
    if (!createContact) return {status:"not_found"};
    const result = await execute({...ctx, slug:"GOOGLECONTACTS_CREATE_CONTACT", args:{
      personFields:FIELDS, names:[{givenName:name}], birthdays}});
    if (!birthdayDate(result?.person || result)) throw Error("write_unconfirmed");
    return {status:"created", name};
  }
  const person = matches[0], resourceName = person.resourceName;
  if (!resourceName || !/^people\/[^/]+$/.test(resourceName)) throw Error("not_contact");
  const fresh = await execute({...ctx, slug:"GOOGLECONTACTS_GET_PERSON", args:{resourceName, personFields:FIELDS}});
  const current = fresh?.person || fresh;
  if (!current?.etag || !current?.metadata?.sources?.some(s => s.type === "CONTACT")) throw Error("not_contact");
  const previous = birthdayDate(current);
  const preserveYear = !date.year && previous?.year
    && parseBirthdayDate(String(date.day) + "/" + date.month + "/" + previous.year);
  if (preserveYear) birthdays[0].date = {...date, year:previous.year};
  const updated = await execute({...ctx, slug:"GOOGLECONTACTS_UPDATE_CONTACT", args:{
    resourceName, updatePersonFields:"birthdays", personFields:FIELDS,
    person:{etag:current.etag, metadata:current.metadata, birthdays}}});
  const actual = birthdayDate(updated?.person || updated);
  if (!actual || actual.day !== date.day || actual.month !== date.month || (date.year && actual.year !== date.year))
    throw Error("write_unconfirmed");
  return {status:"updated", name:displayName(current) || name};
}
export async function answerBirthday({supabase, memberId, apiKey, question, fetchImpl = fetch, now = new Date(), timeZone}) {
  const intent = birthdayIntent(question);
  if (!intent) return null;
  try {
    const integration = await getContactsIntegration(supabase, memberId);
    if (!integration) return "Este integrante todavía no tiene Google Contacts conectado en Composio.";
    const ctx = {apiKey, integration, fetchImpl};
    if (intent.kind === "write") {
      if (!intent.name) return "¿De qué contacto querés guardar el cumpleaños? Decime el nombre y la fecha.";
      const result = await saveGoogleBirthday(ctx, intent);
      if (result.status === "ambiguous") return "Hay varios contactos que coinciden: " + result.names.join(", ") + ". Decime el nombre completo.";
      if (result.status === "not_found") return "No encontré ese contacto. Podés crearlo en Google Contacts o pedirme explícitamente que lo cree.";
      return "Listo, el cumpleaños de " + result.name + " quedó registrado en Google Contacts el " + formatBirthdayDate(intent.date) + ".";
    }
    const people = await listBirthdayContacts(ctx);
    if (intent.name) {
      const matches = matchBirthdayNames(people, intent.name);
      if (matches.length > 1) return "Hay varios contactos que coinciden: " + matches.map(displayName).slice(0,8).join(", ") + ". Decime el nombre completo.";
      if (!matches.length) return "No encontré ese contacto en Google Contacts.";
      const d = birthdayDate(matches[0]);
      return d ? displayName(matches[0]) + " cumple años el " + formatBirthdayDate(d) + "."
        : displayName(matches[0]) + " no tiene cumpleaños registrado en Google Contacts.";
    }
    const rows = upcomingBirthdays(people, {...intent, now, timeZone});
    if (!rows.length) return "No encontré cumpleaños para ese período en Google Contacts.";
    return "Según Google Contacts, " + rows.slice(0,30).map(r =>
      r.name + " cumple el " + formatBirthdayDate({day:r.day,month:r.month})).join(". ") + ".";
  } catch (error) {
    if (error.message === "write_unconfirmed") return "Google no confirmó el cambio. Revisá el contacto antes de repetirlo.";
    if (error.message === "not_connected") return "Google Contacts no está conectado para este integrante.";
    return "No pude consultar o actualizar Google Contacts. Revisá la conexión y los permisos en Composio.";
  }
}
