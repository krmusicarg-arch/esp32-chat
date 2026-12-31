import test from "node:test";
import assert from "node:assert/strict";
import { getUpcomingReminders } from "./services/reminders.service.mjs";
import { nextReminderOccurrence } from "./services/reminder_occurrences.mjs";

test("24 h excluye avisos vencidos aunque sean semanales", async () => {
  const now = new Date("2027-01-07T15:00:00Z");
  const rows = [
    {title:"Ayer", scheduled_at:"2027-01-06T12:00:00Z", recurrence_rule:"weekly"},
    {title:"Hoy", scheduled_at:"2027-01-07T18:00:00Z", recurrence_rule:"weekly"},
    {title:"Mañana dentro", scheduled_at:"2027-01-08T14:59:00Z", recurrence_rule:"weekly"},
    {title:"Fuera", scheduled_at:"2027-01-08T16:00:00Z", recurrence_rule:"weekly"},
    {title:"Serie atrasada", scheduled_at:"2027-01-01T12:00:00Z", recurrence_rule:"weekly",
      recurrence_timezone:"America/Argentina/Cordoba"},
  ];
  const result = await getUpcomingReminders({select:async (table, query) => {
    assert.equal(table, "reminders_with_schedule");
    assert.match(query.get("or"), /recurrence_rule.neq.none/);
    return rows;
  }}, {now, hours:24});
  assert.deepEqual(result.map(r => r.title), ["Hoy", "Serie atrasada", "Mañana dentro"]);
  assert.equal(result[1].scheduled_at, "2027-01-08T12:00:00.000Z");
});

test("semanal conserva el día y hora local al cruzar un cambio horario", () => {
  const next = nextReminderOccurrence({
    scheduled_at:"2027-03-07T14:00:00Z", recurrence_rule:"weekly",
    recurrence_timezone:"America/New_York",
  }, new Date("2027-03-10T12:00:00Z"));
  assert.equal(next.toISOString(), "2027-03-14T13:00:00.000Z");
});

test("mensual limita el día al último del mes", () => {
  const next = nextReminderOccurrence({
    scheduled_at:"2027-01-31T12:00:00Z", recurrence_rule:"monthly",
    recurrence_timezone:"America/Argentina/Cordoba",
  }, new Date("2027-02-10T12:00:00Z"));
  assert.equal(next.toISOString(), "2027-02-28T12:00:00.000Z");
});
