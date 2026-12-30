import test from "node:test";
import assert from "node:assert/strict";
import {
  answerContacts,
  contactsSearchQuery,
  formatContacts,
  rankContacts,
  isContactsRequest,
  searchGoogleContacts,
} from "./services/contacts.service.mjs";

test("detects Google Contacts requests only when contacts are mentioned explicitly", () => {
  assert.equal(isContactsRequest("Buscame en contactos el teléfono de Juan"), true);
  assert.equal(isContactsRequest("¿Cuál es el mail del pediatra en mis contactos?"), true);
  assert.equal(isContactsRequest("Mostrame mis contactos"), true);
  assert.equal(isContactsRequest("Buscá en Google Contacts a Gómez"), true);
  assert.equal(isContactsRequest("Teléfono de Karina en contactos"), true);
  assert.equal(isContactsRequest("Buscame la factura de EPEC en Drive"), false);
  assert.equal(isContactsRequest("¿Cuál es el mail de Juan en Gmail?"), false);
  assert.equal(isContactsRequest("Mandale un mensaje a Karina"), false);
  assert.equal(isContactsRequest("Hoy agregué un contacto nuevo"), false);
  assert.equal(isContactsRequest("Qué lindo día hoy"), false);
});

test("extracts bounded search terms without generic contact filler words", () => {
  assert.equal(contactsSearchQuery("Buscame en contactos el teléfono de Juan Pérez"), "juan pérez");
  assert.equal(contactsSearchQuery("Mostrame mis contactos"), "");
  assert.equal(contactsSearchQuery("¿Cuál es el mail del pediatra en Google Contacts?"), "pediatra");
  assert.equal(contactsSearchQuery("Pasame los contactos de los medicos que tengas"), "medico");
  assert.equal(contactsSearchQuery("Buscame los contactos de médicos guardados"), "médico");
  assert.equal(contactsSearchQuery("Mostrame los contactos de pediatras agendados"), "pediatra");
  assert.equal(contactsSearchQuery("Buscame en contactos a los doctores"), "doctor");
  assert.equal(contactsSearchQuery("Buscame en contactos a Tomás"), "tomás");
});

test("uses GOOGLECONTACTS_SEARCH_CONTACTS when query terms are present", async () => {
  const integration = { connected_account_id: "ca_test", composio_user_id: "member-test" };
  const supabase = {
    select: async (table, query) => {
      assert.equal(table, "family_member_integrations");
      assert.equal(query.get("family_member_id"), "eq.member-test");
      assert.equal(query.get("provider"), "eq.google_contacts");
      assert.equal(query.get("active"), "eq.true");
      return [integration];
    },
  };
  const answer = await answerContacts({
    supabase,
    memberId: "member-test",
    apiKey: "test",
    question: "Buscame en contactos el teléfono del pediatra",
    fetchImpl: async (url, options) => {
      assert.match(url, /GOOGLECONTACTS_SEARCH_CONTACTS$/);
      const body = JSON.parse(options.body);
      assert.equal(body.connected_account_id, "ca_test");
      assert.equal(body.user_id, "member-test");
      assert.equal(body.arguments.query, "pediatra");
      assert.equal(body.arguments.read_mask, "names,phoneNumbers,emailAddresses,birthdays,nicknames");
      return {
        ok: true,
        json: async () => ({
          successful: true,
          data: {
            response_data: {
              results: [
                {
                  person: {
                    names: [{ displayName: "Dr. Juan Gómez" }],
                    organizations: [{ name: "Clínica del Niño" }],
                    phoneNumbers: [{ value: "+54 351 555-0101" }, { value: "+54 351 555-0101" }],
                    emailAddresses: [{ value: "pediatra@example.com" }],
                    birthdays: [{ date: { day: 14, month: 5 } }],
                  },
                },
              ],
            },
          },
        }),
      };
    },
  });
  assert.match(answer, /Dr\. Juan Gómez/);
  assert.doesNotMatch(answer, /Clínica del Niño|351 555|pediatra@example|14\/05/);
});

test("uses GOOGLECONTACTS_LIST_CONNECTIONS when listing contacts without a filter", async () => {
  const answer = await answerContacts({
    supabase: { select: async () => [{ connected_account_id: "ca_test", composio_user_id: "member-test" }] },
    memberId: "member-test",
    apiKey: "test",
    question: "Mostrame mis contactos",
    fetchImpl: async (url, options) => {
      assert.match(url, /GOOGLECONTACTS_LIST_CONNECTIONS$/);
      const body = JSON.parse(options.body);
      assert.equal(body.arguments.person_fields, "names,phoneNumbers,emailAddresses,birthdays,nicknames");
      return {
        ok: true,
        json: async () => ({
          successful: true,
          data: {
            connections: [
              { names: [{ displayName: "Ana Ruiz" }], phoneNumbers: [{ value: "351-400-1234" }] },
            ],
          },
        }),
      };
    },
  });
  assert.match(answer, /Ana Ruiz/);
  assert.doesNotMatch(answer, /351-400-1234/);
});

test("muestra solo nombres para varias coincidencias y datos para un nombre exacto", async () => {
  const people = [
    {names:[{displayName:"Daniel Ruiz", givenName:"Daniel", familyName:"Ruiz"}], phoneNumbers:[{value:"111111"}], emailAddresses:[{value:"d@example.com"}]},
    {names:[{displayName:"Daniel Pérez", givenName:"Daniel", familyName:"Pérez"}], phoneNumbers:[{value:"222222"}]},
  ];
  const ask = question => answerContacts({
    supabase:{select:async () => [{connected_account_id:"ca", composio_user_id:"member"}]},
    memberId:"member", apiKey:"test", question,
    fetchImpl:async url => ({ok:true, json:async () => ({successful:true, data:
      url.endsWith("LIST_CONTACT_GROUPS") ? {contactGroups:[]} : {results:people.map(person => ({person}))}
    })}),
  });
  const many = await ask("Buscame en contactos Daniel");
  assert.match(many, /Daniel Ruiz/);
  assert.match(many, /Daniel Pérez/);
  assert.doesNotMatch(many, /111111|222222|d@example/);
  const exact = await ask("Buscame en contactos Daniel Ruiz");
  assert.match(exact, /111111/);
  assert.match(exact, /d@example/);
  assert.doesNotMatch(exact, /Daniel Pérez|222222/);
});

test("handles missing connection, empty results and API errors cleanly", async () => {
  assert.match(
    await answerContacts({ memberId: "x", apiKey: "test", question: "Mostrame mis contactos", supabase: { select: async () => [] } }),
    /todavía no tiene Google Contacts conectado/,
  );
  await assert.rejects(searchGoogleContacts({ apiKey: "test", integration: {}, question: "Mostrame mis contactos" }));
  assert.match(
    await answerContacts({
      memberId: "x",
      apiKey: "test",
      question: "Mostrame mis contactos",
      supabase: { select: async () => [{ connected_account_id: "ca_test", composio_user_id: "x" }] },
      fetchImpl: async () => { throw new Error("network"); },
    }),
    /No pude consultar Google Contacts/,
  );
  assert.match(formatContacts([]), /No encontré contactos/);
});

test("matches reordered names, accents, prefixes and small typos across pages", async () => {
  const daniel = { resourceName: "people/1", names: [{ displayName: "Ruiz, Daniel", givenName: "Daniel", familyName: "Ruiz" }], phoneNumbers: [{ value: "351123456" }] };
  const other = { resourceName: "people/2", names: [{ displayName: "Daniel Pérez" }] };
  const calls = [];
  const people = await searchGoogleContacts({
    apiKey: "test", integration: { connected_account_id: "ca_test", composio_user_id: "test" },
    question: "Buscame en contactos Daniell Ruis",
    fetchImpl: async (url, options) => {
      const args = JSON.parse(options.body).arguments;
      if (url.endsWith("LIST_CONTACT_GROUPS")) return { ok:true, json:async () => ({successful:true, data:{contactGroups:[]}}) };
      calls.push({ url, args });
      if (url.endsWith("SEARCH_CONTACTS")) return { ok: true, json: async () => ({ successful: true, data: { results: [] } }) };
      const data = args.page_token ? { connections: [daniel] } : { connections: [other], nextPageToken: "page2" };
      return { ok: true, json: async () => ({ successful: true, data }) };
    },
  });
  assert.equal(people[0].resourceName, "people/1");
  assert.equal(calls.length, 3);
  assert.equal(calls[2].args.page_token, "page2");
});

test("busca la etiqueta Familia por memberships y no por Empresa", async () => {
  const calls = [];
  const answer = await answerContacts({
    supabase: { select:async () => [{connected_account_id:"ca", composio_user_id:"member"}] },
    memberId:"member", apiKey:"test", question:"Mostrame los contactos de la etiqueta Familia",
    fetchImpl:async (url, options) => {
      const args = JSON.parse(options.body).arguments;
      calls.push(url);
      let data;
      if (url.endsWith("LIST_CONTACT_GROUPS")) data = {contactGroups:[
        {name:"Familia", resourceName:"contactGroups/familia"}]};
      else if (url.endsWith("LIST_CONNECTIONS")) {
        assert.match(args.person_fields, /memberships/);
        data = args.page_token ? {connections:[
          {names:[{displayName:"Luisina"}], memberships:[{contactGroupMembership:{contactGroupResourceName:"contactGroups/familia"}}]}
        ]} : {connections:[{names:[{displayName:"Otro"}], organizations:[{name:"Familia"}]}], nextPageToken:"next"};
      } else throw Error("unexpected action");
      return {ok:true, json:async () => ({successful:true, data})};
    },
  });
  assert.match(answer, /Luisina/);
  assert.doesNotMatch(answer, /Otro/);
  assert.equal(calls.length, 3);
});

test("quita Empresa del ranking de contactos", () => {
  assert.equal(rankContacts([{names:[{displayName:"Otro"}], organizations:[{name:"Familia"}]}], "Familia").length, 0);
});

test("lee etiquetas y membresías con formatos anidados y snake_case", async () => {
  const answer = await answerContacts({
    supabase:{select:async () => [{connected_account_id:"ca", composio_user_id:"member"}]},
    memberId:"member", apiKey:"test", question:"Mostrame los contactos de la etiqueta Familia",
    fetchImpl:async (url, options) => {
      const args = JSON.parse(options.body).arguments;
      let data;
      if (url.endsWith("LIST_CONTACT_GROUPS")) {
        data = args.page_token
          ? {contact_groups:[{formatted_name:"Familia", resource_name:"contactGroups/123"}]}
          : {contact_groups:[], next_page_token:"next"};
      } else if (url.endsWith("LIST_CONNECTIONS")) {
        data = {connections:[{names:[{displayName:"Luisina"}], memberships:[
          {contact_group_membership:{contact_group_resource_name:"contactGroups/123"}}]}]};
      } else throw Error("unexpected action");
      return {ok:true, json:async () => ({successful:true, data:{response_data:{data}}})};
    },
  });
  assert.match(answer, /Familia/);
  assert.match(answer, /Luisina/);
});

test("indica las etiquetas de la cuenta conectada cuando no coincide", async () => {
  const answer = await answerContacts({
    supabase:{select:async () => [{connected_account_id:"ca", composio_user_id:"member"}]},
    memberId:"member", apiKey:"test", question:"Mostrame los contactos de la etiqueta Familia",
    fetchImpl:async () => ({ok:true, json:async () => ({successful:true, data:{
      contactGroups:[{name:"Amigos", resourceName:"contactGroups/1"}]}})}),
  });
  assert.match(answer, /cuenta de Google Contacts conectada/);
  assert.match(answer, /Amigos/);
});

test("lista etiquetas reales de Google Contacts sin consultar Gmail ni contactos", async () => {
  const answer = await answerContacts({
    supabase:{select:async () => [{connected_account_id:"ca", composio_user_id:"member"}]},
    memberId:"member", apiKey:"test", question:"Mostrame las etiquetas de Google Contacts",
    fetchImpl:async url => {
      assert.match(url, /LIST_CONTACT_GROUPS$/);
      return {ok:true, json:async () => ({successful:true, data:{contactGroups:[
        {name:"Familia", resourceName:"contactGroups/1"},
        {name:"Amigos", resourceName:"contactGroups/2"}
      ]}})};
    },
  });
  assert.match(answer, /Familia/);
  assert.match(answer, /Amigos/);
  assert.equal(isContactsRequest("¿Qué etiquetas tengo en Google Contacts?"), true);
});
test("keeps personal names intact and ranks reversed or abbreviated names", () => {
  assert.equal(contactsSearchQuery("Buscame en contactos Carlos Ruiz"), "carlos ruiz");
  const people = [{ names: [{ displayName: "Ruiz, Daniel" }] }, { names: [{ displayName: "Daniel Gómez" }] }];
  assert.equal(rankContacts(people, "Daniel Ruiz")[0].person, people[0]);
  assert.equal(rankContacts(people, "Dani Rui")[0].matched, 2);
});
