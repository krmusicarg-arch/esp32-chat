import { isBirthdayContent } from "./birthday_terms.mjs";

export async function getUpcomingReminders(supabase, {
  now,
  hours = 24,
  limit = 5,
  includeRecurring = false,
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
  } else {
    query.set("scheduled_at", `lte.${cutoff}`);
    query.append("scheduled_at", `gte.${now.toISOString()}`);
  }
  return (await supabase.select("reminders_with_schedule", query)).filter(r => {
    if (isBirthdayContent([r.title, r.description].join(" "))) return false;
    if (includeRecurring) return true;
    const scheduled = Date.parse(r.scheduled_at);
    return Number.isFinite(scheduled) && scheduled >= now.getTime() && scheduled <= Date.parse(cutoff);
  });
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
