import test from "node:test";
import assert from "node:assert/strict";
import { requestedRecurrence, isOneOffReminderRequest } from "./services/reminder_recurrence.mjs";
import { saveReminders, getUpcomingReminders } from "./services/reminders.service.mjs";

test("reconoce frecuencias explícitas", () => {
  assert.equal(requestedRecurrence("Recordá que todos los jueves hay promoción en Carrefour"), "weekly");
  assert.equal(requestedRecurrence("Recordame cada día tomar agua"), "daily");
  assert.equal(requestedRecurrence("Recordame cada mes revisar la factura"), "monthly");
  assert.equal(requestedRecurrence("Recordame mañana pagar gas"), null);
  assert.equal(isOneOffReminderRequest("Recordame mañana pagar gas"), true);
  assert.equal(isOneOffReminderRequest("Recordá todos los jueves la promoción"), false);
});

test("solo persiste avisos recurrentes con próxima ejecución", async () => {
  const calls = [];
  await saveReminders({rpc:async (...args) => calls.push(args)}, {
    memberId:"m", sourceMessageId:"s", reminders:[
      {title:"Pago único", scheduledAt:"2027-01-01", recurrenceRule:"none"},
      {title:"Promoción", scheduledAt:"2027-01-07T12:00:00Z", recurrenceRule:"weekly"},
    ],
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0][1].p_recurrence_rule, "weekly");
});

test("lee recordatorios desde la vista de horarios", async () => {
  await getUpcomingReminders({select:async (table, query) => {
    assert.equal(table, "reminders_with_schedule");
    assert.match(query.get("or"), /recurrence_rule.neq.none/);
    return [];
  }}, {now:new Date("2027-01-01T00:00:00Z"), includeRecurring:true});
});
