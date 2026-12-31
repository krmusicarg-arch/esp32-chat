import test from "node:test";
import assert from "node:assert/strict";
import { getUpcomingReminders } from "./services/reminders.service.mjs";

test("24 h excluye avisos vencidos aunque sean semanales", async () => {
  const now = new Date("2027-01-07T15:00:00Z");
  const rows = [
    {title:"Ayer", scheduled_at:"2027-01-06T12:00:00Z", recurrence_rule:"weekly"},
    {title:"Hoy", scheduled_at:"2027-01-07T18:00:00Z", recurrence_rule:"weekly"},
    {title:"Mañana dentro", scheduled_at:"2027-01-08T14:59:00Z", recurrence_rule:"weekly"},
    {title:"Fuera", scheduled_at:"2027-01-08T16:00:00Z", recurrence_rule:"weekly"},
  ];
  const result = await getUpcomingReminders({select:async (table, query) => {
    assert.equal(table, "reminders_with_schedule");
    assert.deepEqual(query.getAll("scheduled_at"), [
      "lte.2027-01-08T15:00:00.000Z", "gte.2027-01-07T15:00:00.000Z",
    ]);
    return rows;
  }}, {now, hours:24});
  assert.deepEqual(result.map(r => r.title), ["Hoy", "Mañana dentro"]);
});
