import test from "node:test";
import assert from "node:assert/strict";
import { isDriveRequest, driveSearchTerms, buildDriveQuery, getDriveIntegration, searchDriveFiles, formatDriveFiles, answerDrive } from "./services/drive.service.mjs";

test("detects Drive searches only when Drive is mentioned explicitly", () => {
  assert.equal(isDriveRequest("Buscame la escritura de casa en Drive"), true);
  assert.equal(isDriveRequest("busca en drive partidas de nacimientos"), true);
  assert.equal(isDriveRequest("Mostrame los últimos archivos de Google Drive"), true);
  assert.equal(isDriveRequest("¿Dónde está la póliza del auto?"), false);
  assert.equal(isDriveRequest("Qué lindo día para tocar el bajo"), false);
  assert.equal(isDriveRequest("Tengo que pagar EPEC"), false);
  assert.equal(isDriveRequest("Buscame las partidas de nacimiento"), false);
  assert.equal(isDriveRequest("¿Tenés las partidas de nacimiento?"), false);
  assert.equal(isDriveRequest("Hoy jugué una partida de ajedrez"), false);
  assert.equal(isDriveRequest("Ayer subí un archivo a Drive"), false);
});
test("builds a bounded search with document terms", () => {
  assert.deepEqual(driveSearchTerms("Buscame la factura de EPEC en Drive"), ["factura", "epec"]);
  assert.match(buildDriveQuery("Buscame la factura de EPEC en Drive"), /trashed = false.*fullText contains 'factura'.*fullText contains 'epec'/);
  assert.equal(buildDriveQuery("Mostrame los últimos archivos de Drive"), "trashed = false");
  assert.match(buildDriveQuery("Buscame las partidas de nacimiento"), /name contains 'partida'.*name contains 'partidas'.*fullText contains 'nacimiento'/);
});
test("uses the selected member's integration and omits web links", async () => {
  const integration = { connected_account_id: "ca_test", composio_user_id: "member-test" };
  const supabase = { select: async (table, query) => {
    assert.equal(table, "family_member_integrations");
    assert.equal(query.get("family_member_id"), "eq.member-test");
    assert.equal(query.get("provider"), "eq.google_drive");
    return [integration];
  } };
  const answer = await answerDrive({ supabase, memberId: "member-test", apiKey: "test",
    question: "Buscame la factura de EPEC en Drive", fetchImpl: async (url, options) => {
      assert.match(url, /GOOGLEDRIVE_FIND_FILE$/);
      const body = JSON.parse(options.body);
      assert.equal(body.connected_account_id, "ca_test");
      assert.equal(body.user_id, "member-test");
      assert.match(body.arguments.q, /epec/);
      return { ok: true, json: async () => ({ successful: true, data: { files: [
        { id: "file_123", name: "Factura EPEC", modifiedTime: "2026-12-01T12:00:00Z", webViewLink: "https://drive.google.com/file/d/file_123/view" }
      ] } }) };
    } });
  assert.match(answer, /Factura EPEC/);
  assert.doesNotMatch(answer, /https?:\/\//);
});
test("missing connection and failed calls have clear responses", async () => {
  assert.match(await answerDrive({ memberId: "x", apiKey: "test", supabase: { select: async () => [] } }), /todavía no tiene/);
  await assert.rejects(searchDriveFiles({ apiKey: "test", integration: {}, question: "Drive" }));
  assert.match(await answerDrive({ memberId: "x", apiKey: "test",
    supabase: { select: async () => [{ connected_account_id: "ca_test", composio_user_id: "x" }] },
    question: "Buscame archivos de Drive", fetchImpl: async () => { throw Error(); } }), /No pude/);
  assert.match(formatDriveFiles([]), /No encontré/);
});

