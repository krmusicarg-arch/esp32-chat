import {
  esp32ReadCredentialsMatch,
  isHttpsRequest,
  mobileCorsResponse,
  verifyMobileSessionToken,
} from "./mobile_auth.mjs";
import {
  assertActiveDevice,
  deviceTokenMatches,
  getCalendarIntegration,
  getActiveFamilyMembers,
  getFamilySettings,
} from "../services/family.service.mjs";
import {
  listConversations,
  listConversationMessages,
} from "../services/conversations.service.mjs";
import { respondReminders } from "./reminder_speech.mjs";
import { taskSpeech, taskListChecksum } from "./task_speech.mjs";
import { deleteGoogleTask, getBoardTasks, transitionGoogleTasks } from "../services/tasks.service.mjs";
import { getUpcomingReminders } from "../services/reminders.service.mjs";
import { getContactsIntegration } from "../services/contacts.service.mjs";
import { listBirthdayContacts, upcomingBirthdays, formatBirthdayDate } from "../services/birthday_contacts.mjs";
import {
  CalendarApiError,
  DEFAULT_TIME_ZONE,
  listCalendarEvents,
  parseCalendarRange,
} from "../services/calendar.service.mjs";

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const OPEN_TASK_STATUSES = ["pending"];
const ALL_TASK_STATUSES = ["pending", "completed"];

function respond(res, status, payload) {
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
  });
  res.end(JSON.stringify(payload));
}

function clampInteger(value, fallback, minimum, maximum) {
  const parsed = Number.parseInt(value, 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(Math.max(parsed, minimum), maximum);
}

function parseCoordinate(value, minimum, maximum) {
  if (value === null || value === undefined || value === "") return null;
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < minimum || parsed > maximum) return null;
  return parsed;
}

async function readRequestBody(req) {
  if (req.body !== undefined) {
    return typeof req.body === "string" ? JSON.parse(req.body) : req.body;
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 4096) throw new Error("Request body too large");
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

function requestedToken(req) {
  const authorization = req.headers?.authorization || "";
  return authorization.startsWith("Bearer ") ? authorization.slice("Bearer ".length) : "";
}

function selectMember(members, requestedId, fallbackId) {
  const selectedId = requestedId || fallbackId;
  if (!selectedId) {
    const error = new Error("A speaker must be selected");
    error.code = "SPEAKER_REQUIRED";
    throw error;
  }
  if (!UUID_PATTERN.test(selectedId)) {
    const error = new Error("Speaker identifier is invalid");
    error.code = "INVALID_SPEAKER";
    throw error;
  }
  const member = members.find((candidate) => candidate.id === selectedId);
  if (!member) {
    const error = new Error("Speaker is not an active family member");
    error.code = "INVALID_SPEAKER";
    throw error;
  }
  return member;
}

function memberNames(members) {
  return new Map(members.map((item) => [item.id, item.name]));
}

function mapConversation(row) {
  return {
    id: row.id,
    channel: row.channel || null,
    startedAt: row.started_at || null,
    endedAt: row.ended_at || null,
    metadata: row.metadata || {},
  };
}

function mapTask(row, names) {
  return {
    id: row.id,
    description: row.description,
    status: row.status,
    createdBy: row.created_by || null,
    createdByName: names.get(row.created_by) || null,
    assignedTo: row.assigned_to || null,
    assignedToName: row.assigned_to_name || names.get(row.assigned_to) || null,
    dueAt: row.due_at || null,
    updatedAt: row.updated_at || null,
  };
}

function mapReminder(row) {
  return {
    id: row.id,
    taskId: row.task_id || null,
    title: row.title,
    description: row.description || null,
    scheduledAt: row.scheduled_at || null,
    status: row.status,
    recurrenceRule: row.recurrence_rule || "none",
    recurrenceTimezone: row.recurrence_timezone || null,
    metadata: row.metadata || {},
  };
}

function mapBirthday(row, names) {
  return {
    id: row.id,
    content: row.content,
    subjectMemberId: row.subject_member_id || null,
    subjectName: names.get(row.subject_member_id) || null,
    importance: Number.isFinite(Number(row.importance)) ? Number(row.importance) : null,
  };
}

export function createReadApiHandler({
  config,
  supabase,
  fetchImpl = fetch,
  clock = () => new Date(),
  weatherSummary = null,
}) {
  return async function handleReadApi(req, res) {
    res = mobileCorsResponse(req, res, config, "GET, PATCH, DELETE, OPTIONS");
    if (req.method === "OPTIONS") {
      res.writeHead(204);
      res.end();
      return;
    }
    if (!(["GET", "PATCH", "DELETE"].includes(req.method))) {
      return respond(res, 405, { status: "method_not_allowed" });
    }

    const url = new URL(req.url || "/", "http://localhost");
    const pathname = url.pathname.replace(/^\/api(?=\/)/, "");
    const token = requestedToken(req);
    const mobileSession = verifyMobileSessionToken(config.mobileSessionSecret, token, clock());
    const deviceAuthorized = token.length >= 24 && token.length <= 512
      && deviceTokenMatches(config.deviceToken, token);
    const esp32ReadAuthorized = esp32ReadCredentialsMatch(req.headers?.authorization || "", config);
    if (esp32ReadAuthorized && !isHttpsRequest(req)) {
      return respond(res, 400, { status: "https_required" });
    }
    if (esp32ReadAuthorized && (req.method !== "GET" || pathname !== "/reminders")) {
      return respond(res, 403, { status: "read_only_credentials" });
    }
    if (!mobileSession && !deviceAuthorized && !esp32ReadAuthorized) {
      return respond(res, 401, { status: "unauthorized" });
    }
    if (!supabase) {
      return respond(res, 503, { status: "family_storage_error" });
    }

    if (esp32ReadAuthorized) {
      try {
        const hours = clampInteger(url.searchParams.get("hours"), 24, 1, 720);
        const limit = clampInteger(url.searchParams.get("limit"), 10, 1, 50);
        const reminders = await getUpcomingReminders(supabase, { now: clock(), hours, limit });
        return await respondReminders(res, url, reminders.map(mapReminder), respond);
      } catch (error) {
        console.warn("[Read API] generic reminder lookup failed:", error.name || "Error");
        return respond(res, 503, { status: "reminders_unavailable" });
      }
    }

    const requestedSpeaker = url.searchParams.get("speaker_id") || "";
    if (mobileSession && requestedSpeaker && requestedSpeaker !== mobileSession.speakerId) {
      return respond(res, 403, { status: "speaker_mismatch" });
    }
    const speakerId = mobileSession ? mobileSession.speakerId : requestedSpeaker;

    try {
      if (!mobileSession) await assertActiveDevice(supabase, config.deviceId);
      const settings = await getFamilySettings(supabase);
      const members = await getActiveFamilyMembers(supabase, settings);
      const member = selectMember(members, speakerId, config.familyMemberId);
      const names = memberNames(members);

      if (url.pathname.replace(/^\/api(?=\/)/, "") === "/tasks" && req.method !== "GET") {
        let body;
        try {
          body = await readRequestBody(req);
        } catch {
          return respond(res, 400, { status: "invalid_request" });
        }
        if (typeof body?.task_id !== "string" || !body.task_id) {
          return respond(res, 400, { status: "invalid_task" });
        }
        if (req.method === "PATCH") {
          if (body.status !== "completed") return respond(res, 400, { status: "invalid_task_status" });
          await transitionGoogleTasks({
            apiKey: config.composioApiKey,
            supabase,
            taskIds: [body.task_id],
            status: "completed",
            allowedMemberIds: members.map((item) => item.id),
            fetchImpl,
          });
        } else {
          await deleteGoogleTask({
            apiKey: config.composioApiKey,
            supabase,
            taskId: body.task_id,
            allowedMemberIds: members.map((item) => item.id),
            fetchImpl,
          });
        }
        return respond(res, 200, { status: "ok" });
      }
      if (pathname === "/calendar") {
        const month = Number(url.searchParams.get("month"));
        const year = Number(url.searchParams.get("year"));
        if (!Number.isInteger(month) || month < 1 || month > 12
            || !Number.isInteger(year) || year < 2000 || year > 2100) {
          return respond(res, 400, { status: "invalid_request" });
        }
        if (!config.composioCalendarEnabled || !config.composioApiKey) {
          return respond(res, 503, { status: "calendar_not_configured" });
        }
        try {
          const integration = await getCalendarIntegration(supabase, member.id);
          if (!integration) return respond(res, 503, { status: "calendar_not_connected" });
          const monthName = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"][month - 1];
          const range = parseCalendarRange(`${monthName} de ${year}`, clock(), settings.timezone || DEFAULT_TIME_ZONE);
          const calendar = await listCalendarEvents({
            apiKey: config.composioApiKey,
            connectedAccountId: integration.connected_account_id,
            userId: integration.composio_user_id,
            calendarId: integration.calendar_id || config.composioCalendarId,
            range,
            fetchImpl,
          });
          return respond(res, 200, {
            status: "ok",
            month,
            year,
            timezone: settings.timezone || DEFAULT_TIME_ZONE,
            events: calendar.events,
          });
        } catch (error) {
          const status = error instanceof CalendarApiError ? error.code : "calendar_unavailable";
          console.warn("[Read API] calendar lookup failed:", status);
          return respond(res, 503, { status });
        }
      }

      if (pathname === "/conversations") {
        const limit = clampInteger(url.searchParams.get("limit"), 20, 1, 50);
        const conversations = await listConversations(supabase, {
          memberId: member.id,
          limit,
        });
        return respond(res, 200, {
          status: "ok",
          conversations: conversations.map(mapConversation),
        });
      }

      if (pathname === "/conversations/messages") {
        const conversationId = url.searchParams.get("conversation_id") || "";
        if (!UUID_PATTERN.test(conversationId)) {
          return respond(res, 400, { status: "invalid_request" });
        }
        const limit = clampInteger(url.searchParams.get("limit"), 50, 1, 200);
        const messages = await listConversationMessages(supabase, {
          conversationId,
          memberId: member.id,
          limit,
        });
        return respond(res, 200, {
          status: "ok",
          conversationId,
          messages: messages.map((row) => ({
            role: row.role,
            content: row.content,
            createdAt: row.created_at || null,
          })),
        });
      }

      if (pathname === "/tasks") {
        const scope = url.searchParams.get("status") === "all" ? "all" : "open";
        const statuses = scope === "all" ? ALL_TASK_STATUSES : OPEN_TASK_STATUSES;
        const limit = clampInteger(url.searchParams.get("limit"), 20, 1, 100);
        const tasks = await getBoardTasks({
          apiKey: config.composioApiKey,
          supabase,
          members,
          statuses,
          limit,
          fetchImpl,
        });
        const mapped = tasks.map((row) => mapTask(row, names));
        const voice = url.searchParams.get("voice") === "1"
          ? await taskSpeech(mapped) : {};
        if (url.searchParams.get("voice") === "1" && url.searchParams.get("format") === "mp3") {
          if (!voice.speechAudio) return respond(res, 503, { status: "speech_unavailable" });
          const audio = Buffer.from(voice.speechAudio, "base64");
          res.writeHead(200, {
            "content-type": "audio/mpeg", "content-length": audio.length,
            "cache-control": "no-store", "x-task-list-checksum": taskListChecksum(mapped),
          });
          res.end(audio);
          return;
        }
        return respond(res, 200, { status: "ok", tasks: mapped, ...voice });
      }

      if (pathname === "/reminders") {
        const hours = clampInteger(url.searchParams.get("hours"), 24, 1, 720);
        const limit = clampInteger(url.searchParams.get("limit"), 10, 1, 50);
        const reminders = await getUpcomingReminders(supabase, {
          now: clock(),
          hours,
          limit,
          timeZone: settings.timezone,
        });
        return await respondReminders(res, url, reminders.map(mapReminder), respond);
      }

      if (pathname === "/agenda") {
        const latitude = parseCoordinate(url.searchParams.get("latitude"), -90, 90);
        const longitude = parseCoordinate(url.searchParams.get("longitude"), -180, 180);
        const [tasks, reminders, birthdays] = await Promise.all([
          getBoardTasks({
            apiKey: config.composioApiKey,
            supabase,
            members,
            statuses: OPEN_TASK_STATUSES,
            limit: 10,
            fetchImpl,
          }),
          getUpcomingReminders(supabase, { now: clock(), hours: 24, limit: 10, timeZone: settings.timezone }),
          (async () => {
            try {
              const integration = await getContactsIntegration(supabase, member.id);
              const people = await listBirthdayContacts({apiKey:config.composioApiKey, integration, fetchImpl});
              return upcomingBirthdays(people, {now:clock(), timeZone:settings.timezone}).slice(0,20);
            } catch { console.warn("[Birthdays] Google Contacts unavailable"); return []; }
          })(),
        ]);
        let weather = null;
        if (weatherSummary && latitude !== null && longitude !== null) {
          try {
            weather = await weatherSummary(latitude, longitude);
          } catch (error) {
            console.error("[Read API] weather summary failed:", error.name || "Error");
            weather = null;
          }
        }
        return respond(res, 200, {
          status: "ok",
          generatedAt: clock().toISOString(),
          member: { id: member.id, name: member.name },
          timezone: settings.timezone,
          tasks: tasks.map((row) => mapTask(row, names)),
          reminders: reminders.map(mapReminder),
          birthdays: birthdays.map(row => ({id:"google-contact:" + row.name + ":" + row.next,
            content:row.name + " cumple el " + formatBirthdayDate({day:row.day,month:row.month}),
            subjectMemberId:null, subjectName:row.name, importance:null, next:row.next})),
          weather,
        });
      }

      return respond(res, 404, { status: "not_found" });
    } catch (error) {
      if (error.code === "INVALID_CONVERSATION") {
        return respond(res, 403, { status: "invalid_conversation" });
      }
      if (error.code === "SPEAKER_REQUIRED") {
        return respond(res, 400, { status: "speaker_required" });
      }
      if (error.code === "INVALID_SPEAKER") {
        return respond(res, 400, { status: "invalid_speaker" });
      }
      console.error("[Read API] request failed:", {
        name: error.name || "Error",
        ...(typeof error.code === "string" ? { code: error.code } : {}),
        ...(error.details ? { details: error.details } : {}),
      });
      return respond(res, 503, { status: "family_storage_error" });
    }
  };
}
