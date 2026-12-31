import test from "node:test";
import assert from "node:assert/strict";
import {birthdayIntent, parseBirthdayDate, birthdayDate, upcomingBirthdays, saveGoogleBirthday,
  answerBirthday, listBirthdayContacts} from "./services/birthday_contacts.mjs";
import {isBirthdayContent} from "./services/birthday_terms.mjs";
import {saveReminders} from "./services/reminders.service.mjs";
const person = {resourceName:"people/c1", etag:"etag", metadata:{sources:[{type:"CONTACT",etag:"source"}]},
  names:[{displayName:"Daniel Ruiz"}], birthdays:[{date:{day:15,month:3,year:1980}}]};
const integration = {connected_account_id:"account", composio_user_id:"user"};
function mock(people = [person]) {
  const calls = [];
  const fetchImpl = async (url, options) => {
    const slug = url.split("/").pop(), args = JSON.parse(options.body).arguments;
    calls.push({slug,args});
    let data;
    if (slug.endsWith("LIST_CONNECTIONS")) data = {connections:people};
    else if (slug.endsWith("GET_PERSON")) data = person;
    else if (slug.endsWith("UPDATE_CONTACT")) data = {...person, birthdays:args.person.birthdays};
    else if (slug.endsWith("CREATE_CONTACT")) data = {names:args.names,birthdays:args.birthdays};
    else throw Error("unexpected");
    return {ok:true,json:async()=>({successful:true,data:{response_data:data}})};
  };
  return {ctx:{apiKey:"test",integration,fetchImpl}, calls};
}
test("interpreta fechas y preguntas sin inventar año", () => {
  assert.deepEqual(parseBirthdayDate("15 de marzo"), {day:15,month:3});
  assert.deepEqual(parseBirthdayDate("15/03/1980"), {day:15,month:3,year:1980});
  assert.equal(parseBirthdayDate("31/02"), null);
  assert.equal(birthdayIntent("Daniel cumple años el 15 de marzo").name, "Daniel");
  assert.equal(birthdayIntent("¿Cuándo cumple Daniel?").kind, "query");
  assert.equal(birthdayIntent("¿Quién cumple esta semana?").period, "week");
});
test("actualiza solo birthdays y conserva el año conocido", async () => {
  const {ctx,calls} = mock();
  assert.equal((await saveGoogleBirthday(ctx,{name:"Daniel Ruiz",date:{day:16,month:3}})).status, "updated");
  const update = calls.find(c=>c.slug.endsWith("UPDATE_CONTACT"));
  assert.equal(update.args.updatePersonFields, "birthdays");
  assert.deepEqual(update.args.person.birthdays[0].date,{day:16,month:3,year:1980});
});
test("no modifica contactos ambiguos o inexistentes", async () => {
  const {ctx,calls} = mock([person,{...person,resourceName:"people/c2",names:[{displayName:"Daniel Pérez"}]}]);
  assert.equal((await saveGoogleBirthday(ctx,{name:"Daniel",date:{day:1,month:1}})).status,"ambiguous");
  assert.equal(calls.length,1);
  assert.equal((await saveGoogleBirthday(ctx,{name:"Carina",date:{day:1,month:1}})).status,"not_found");
});
test("crea contacto solo si se pidió explícitamente", async () => {
  const {ctx,calls} = mock([]);
  assert.equal((await saveGoogleBirthday(ctx,{name:"Carina",date:{day:2,month:5},createContact:true})).status,"created");
  assert.ok(calls.some(c=>c.slug.endsWith("CREATE_CONTACT")));
});
test("cumpleaños próximos cruzan el año en horario argentino", () => {
  const people = [person,{names:[{displayName:"Carina"}],birthdays:[{date:{day:1,month:1}}]}];
  const rows = upcomingBirthdays(people,{now:new Date("2026-12-31T15:00:00Z"),period:"week"});
  assert.deepEqual(rows.map(r=>r.name),["Carina"]);
  assert.equal(rows[0].next,"2027-01-01");
});
test("no guarda cumpleaños en reminders", async () => {
  const calls = [];
  await saveReminders({rpc:async (...args)=>calls.push(args)}, {memberId:"m",sourceMessageId:"s",
    reminders:[{title:"Cumpleaños de Daniel"},{title:"Pagar gas",scheduledAt:"2027-01-01",recurrenceRule:"weekly"}]});
  assert.equal(calls.length,1);
  assert.equal(calls[0][1].p_title,"Pagar gas");
  assert.equal(isBirthdayContent("Cumpleaños de Daniel"),true);
});
test("consulta usa Google Contacts sin escribir reminders", async () => {
  const {ctx,calls} = mock();
  const supabase = {select:async()=>[integration],rpc:async()=>assert.fail("RPC inesperado")};
  const answer = await answerBirthday({supabase,memberId:"m",apiKey:ctx.apiKey,fetchImpl:ctx.fetchImpl,question:"¿Cuándo cumple Daniel Ruiz?"});
  assert.match(answer,/15 de marzo de 1980/);
  assert.ok(calls.every(c=>c.slug.endsWith("LIST_CONNECTIONS")));
});
