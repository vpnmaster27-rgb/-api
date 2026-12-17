export const TASK_TIME_ZONE = 'Asia/Taipei';

// D+7 is an inclusive calendar day in Asia/Taipei, ending at 23:59:59.999.
export function taskDeadlineAt(task) {
  const start = task.startAt || task.startDate || task.createdAt;
  const value = start || task.dueAt;
  if (!value) return null;
  const literal = typeof value === 'string' && value.match(/^(\d{4})[/-](\d{1,2})[/-](\d{1,2})$/);
  const date = literal
    ? new Date(Date.UTC(Number(literal[1]), Number(literal[2]) - 1, Number(literal[3])))
    : new Date(new Date(value).getTime() + 8 * 3600000);
  if (!Number.isFinite(date.getTime())) return null;
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() + (start ? 8 : 1)) - 8 * 3600000 - 1;
}

function dateKeyFromParts(parts) {
  const values = Object.fromEntries(parts.map(({ type, value }) => [type, value]));
  return `${values.year}-${values.month}-${values.day}`;
}

const taipeiCalendar = new Intl.DateTimeFormat('en-CA', {
  timeZone: TASK_TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit',
});

export function taipeiDateKey(value = Date.now()) {
  if (value == null || value === '') return null;
  if (typeof value === 'string') {
    const match = value.trim().match(/^(\d{4})[/-](\d{1,2})[/-](\d{1,2})$/);
    if (match) return `${match[1]}-${String(match[2]).padStart(2, '0')}-${String(match[3]).padStart(2, '0')}`;
  }
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return null;
  return dateKeyFromParts(taipeiCalendar.formatToParts(date));
}

export function taskStartDateKey(task) {
  return taipeiDateKey(task.startAt ?? task.createdAt ?? task.dueAt ?? task.startDate);
}

export function nextDailyDispatchAt(now = Date.now()) {
  const midnight = Date.parse(`${taipeiDateKey(now)}T00:00:00+08:00`);
  return DISPATCH_MINUTES.map(minute=>midnight+minute*60000).find(time=>time>now)
    ?? midnight+86400000+DISPATCH_MINUTES[0]*60000;
}

export const DISPATCH_TIMES = Object.freeze(['08:35','13:00','18:00']);
const DISPATCH_MINUTES = [515,780,1080];
export const DEFAULT_DISPATCH_TIME = '08:00';
export const validDispatchTime = value => typeof value==='string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(value);
export function taskDispatchAt(task) {
  const date=taskStartDateKey(task);
  if(!date)return null;
  const time=validDispatchTime(task.dispatchTime)?task.dispatchTime:DEFAULT_DISPATCH_TIME;
  const [hour,minute]=time.split(':').map(Number), requested=hour*60+minute;
  // Each slot releases the following half-open window. Early-morning tasks
  // belong to the previous evening's window, including month/year boundaries.
  const slot=DISPATCH_MINUTES.findLast(value=>value<=requested);
  return Date.parse(`${date}T00:00:00+08:00`)+(slot??(DISPATCH_MINUTES.at(-1)-1440))*60000;
}

// Only the scheduled minute may create actual assignments. Startup, syncing,
// roster changes and missed-slot retries must wait for the next fixed slot.
export function taipeiTimeIsPastDispatch(now = Date.now()) {
  const midnight=Date.parse(`${taipeiDateKey(now)}T00:00:00+08:00`);
  return DISPATCH_MINUTES.includes(Math.floor((now-midnight)/60000));
}
