const DAY = 86400000;
const DEFAULT_ZONE = "America/Argentina/Cordoba";

function formatter(zone) {
  return new Intl.DateTimeFormat("en-GB", {
    timeZone:zone, year:"numeric", month:"2-digit", day:"2-digit",
    hour:"2-digit", minute:"2-digit", second:"2-digit", hourCycle:"h23",
  });
}
function wallTime(ms, fmt) {
  const p = Object.fromEntries(fmt.formatToParts(new Date(ms)).map(x => [x.type, x.value]));
  return Date.UTC(+p.year, +p.month-1, +p.day, +p.hour, +p.minute, +p.second, ((ms % 1000)+1000)%1000);
}
function fromWall(wall, fmt) {
  let guess = wall;
  const candidates = [];
  for (let i=0; i<5; i++) {
    candidates.push(guess);
    const difference = wall - wallTime(guess, fmt);
    if (!difference) return guess;
    guess += difference;
  }
  // En un salto horario sin hora local equivalente, elegir la hora posterior.
  return Math.max(...candidates);
}
function safeFormatter(zone) {
  try { const f = formatter(zone || DEFAULT_ZONE); f.format(new Date()); return f; }
  catch { return formatter(DEFAULT_ZONE); }
}

export function startOfReminderDay(now, zone = DEFAULT_ZONE) {
  const fmt = safeFormatter(zone);
  const d = new Date(wallTime(now.getTime(), fmt));
  return new Date(fromWall(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()), fmt));
}

export function previousReminderOccurrence(row) {
  const start = Date.parse(row.scheduled_at);
  if (!Number.isFinite(start) || !["daily","weekly","monthly"].includes(row.recurrence_rule)) return null;
  const fmt = safeFormatter(row.recurrence_timezone);
  const wall = wallTime(start, fmt);
  const previous = row.recurrence_rule === "monthly"
    ? addMonths(wall, -1, row.anchor_day || new Date(wall).getUTCDate())
    : wall - (row.recurrence_rule === "weekly" ? 7 : 1) * DAY;
  return new Date(fromWall(previous, fmt));
}
function addMonths(wall, count, anchor) {
  const d = new Date(wall);
  const first = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth()+count, 1));
  const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth()+1, 0)).getUTCDate();
  return Date.UTC(first.getUTCFullYear(), first.getUTCMonth(), Math.min(anchor,last),
    d.getUTCHours(), d.getUTCMinutes(), d.getUTCSeconds(), d.getUTCMilliseconds());
}

export function nextReminderOccurrence(row, now) {
  const start = Date.parse(row.scheduled_at);
  if (!Number.isFinite(start)) return null;
  const rule = row.recurrence_rule;
  if (start >= now.getTime() || !["daily","weekly","monthly"].includes(rule)) return new Date(start);
  const fmt = safeFormatter(row.recurrence_timezone);
  const initial = wallTime(start, fmt);
  const current = wallTime(now.getTime(), fmt);
  let candidate;
  if (rule === "monthly") {
    const a = new Date(initial), b = new Date(current);
    const months = Math.max(0, (b.getUTCFullYear()-a.getUTCFullYear())*12 + b.getUTCMonth()-a.getUTCMonth());
    const anchor = row.anchor_day || a.getUTCDate();
    candidate = fromWall(addMonths(initial, months, anchor), fmt);
    if (candidate < now.getTime()) candidate = fromWall(addMonths(initial, months+1, anchor), fmt);
  } else {
    const step = (rule === "weekly" ? 7 : 1) * DAY;
    const count = Math.max(0, Math.floor((current-initial)/step));
    candidate = fromWall(initial + count*step, fmt);
    if (candidate < now.getTime()) candidate = fromWall(initial + (count+1)*step, fmt);
  }
  return new Date(candidate);
}
