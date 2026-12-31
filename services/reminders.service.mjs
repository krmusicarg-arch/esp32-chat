import { isBirthdayContent } from "./birthday_terms.mjs";
import { nextReminderOccurrence, previousReminderOccurrence, startOfReminderDay } from "./reminder_occurrences.mjs";

export async function getUpcomingReminders(supabase, {
  now,
  hours = 24,
  limit = 5,
  includeRecurring = false,
  timeZone = "America/Argentina/Cordoba",
}) {
  const cutoff = new Date(now.getTime() + hours * 60 * 60 * 1000).toISOString();
  const query = new URLSearchParams({
    select: "id,task_id,title,description,scheduled_at,status,recurrence_rule,recurrence_timezone,metadata",
    status: "eq.pending",
    order: "scheduled_at.asc",
    limit: String(limit),
  });
  if (includeRecurring) {
    query.set("or", `(scheduled_at.lte.${cutoff},recurrence_rule.neq.none)`);
    return (await supabase.select("reminders_with_schedule", query))
      .filter(r => !isBirthdayContent([r.title, r.description].join(" ")));
  }
  // Una fecha guardada antigua puede pertenecer a una serie todavía activa.
  query.set("or", `(recurrence_rule.neq.none,and(scheduled_at.gte.${now.toISOString()},scheduled_at.lte.${cutoff}))`);
  query.set("order", "scheduled_at.asc,id.asc");
  query.set("limit", "500");
  const rows = [];
  for (let offset=0; ; offset+=500) {
    query.set("offset", String(offset));
    const page = await supabase.select("reminders_with_schedule", query);
    rows.push(...page);
    if (page.length < 500) break;
  }
  const dayStart = startOfReminderDay(now, timeZone);
  const todayCandidates = new Map();
  for (const r of rows) {
    if (!r.id) continue;
    const previous = previousReminderOccurrence(r);
    if (previous && previous >= dayStart && previous <= now) todayCandidates.set(r.id, previous);
  }
  const sentToday = new Set();
  const ids = [...todayCandidates.keys()];
  for (let i=0; i<ids.length; i+=100) {
    const deliveryQuery = new URLSearchParams({
      select:"reminder_id,sent_at", channel:"eq.esp32",
      reminder_id:"in.(" + ids.slice(i,i+100).join(",") + ")",
      sent_at:"gte." + dayStart.toISOString(), limit:"1000",
    });
    const deliveries = await supabase.select("notification_deliveries", deliveryQuery);
    for (const d of deliveries) {
      const sent = Date.parse(d.sent_at);
      if (sent >= dayStart.getTime() && sent <= now.getTime()) sentToday.add(d.reminder_id);
    }
  }
  return rows.filter(r => !isBirthdayContent([r.title, r.description].join(" "))).flatMap(r => {
    const recurring = ["daily","weekly","monthly"].includes(r.recurrence_rule);
    const next = sentToday.has(r.id) ? todayCandidates.get(r.id)
      : nextReminderOccurrence(r, recurring ? dayStart : now);
    const lower = recurring ? dayStart.getTime() : now.getTime();
    return next && next.getTime() >= lower && next.getTime() <= Date.parse(cutoff)
      ? [{...r, scheduled_at:next.toISOString()}] : [];
  }).sort((a,b) => Date.parse(a.scheduled_at)-Date.parse(b.scheduled_at)).slice(0,limit);
}

export async function saveReminders(supabase, { memberId, sourceMessageId, reminders }) {
  for (const [index, reminder] of reminders.entries()) {
    if (isBirthdayContent([reminder.title, reminder.description].join(" "))) continue;
    if (!["daily", "weekly", "monthly"].includes(reminder.recurrenceRule) || !reminder.scheduledAt) continue;
    await supabase.rpc("create_family_reminder", {
      p_task_id: reminder.taskId || null,
      p_title: reminder.title,
      p_description: reminder.description || null,
      p_scheduled_at: reminder.scheduledAt,
      p_created_by: memberId,
      p_metadata: {
        origin: "assistant",
        source_message_id: sourceMessageId,
        reminder_index: index,
      },
      p_recurrence_rule: reminder.recurrenceRule || "none",
    });
  }
}

export async function cancelReminders(supabase, { memberId, reminderIds }) {
  for (const reminderId of reminderIds) {
    await supabase.rpc("cancel_family_reminder", {
      p_reminder_id: reminderId,
      p_member_id: memberId,
    });
  }
}
