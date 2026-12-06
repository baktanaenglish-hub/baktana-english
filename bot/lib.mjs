// Pure logic of the daily goals bot: dates in Israel time, weekly sport goal, which messages are due.
export const TZ = 'Asia/Jerusalem';
export const SPORT_GOAL = 3;
export const MORNING_HOUR = 8;
export const REMINDER_HOURS = [12, 16, 19];
export const EVENING_HOUR = 21;
export const WEEKLY_HOUR = 13; // on Fridays

/** Date, hour and weekday (0 = Sunday) in Israel time. */
export function israelNow(now = Date.now()) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', {
      timeZone: TZ,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      hourCycle: 'h23',
      weekday: 'short',
    })
      .formatToParts(now)
      .map((p) => [p.type, p.value]),
  );
  const dow = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(parts.weekday);
  return { date: `${parts.year}-${parts.month}-${parts.day}`, hour: Number(parts.hour), dow };
}

export function shiftDate(date, days) {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** Dates of the current week, Sunday first, up to and including today. */
export function weekDates({ date, dow }) {
  return Array.from({ length: dow + 1 }, (_, i) => shiftDate(date, i - dow));
}

export function sportStatus(state, nowIl) {
  const week = new Set(weekDates(nowIl));
  const trainings = [...new Set(state.trainings ?? [])];
  const count = trainings.filter((d) => week.has(d)).length;
  const trainedToday = trainings.includes(nowIl.date);
  const skippedToday = state.skippedDate === nowIl.date;
  const daysLeft = 7 - nowIl.dow - (trainedToday ? 1 : 0); // days still available, today included unless done
  const need = Math.max(0, SPORT_GOAL - count);
  return { count, need, trainedToday, skippedToday, daysLeft, urgent: need > 0 && need >= daysLeft };
}

/** English: state.english maps a date to the minutes she reported for that day. */
export function englishStatus(state, nowIl) {
  const log = state.english ?? {};
  const minutes = log[nowIl.date] ?? 0;
  let day = minutes > 0 ? nowIl.date : shiftDate(nowIl.date, -1);
  let streak = 0;
  while ((log[day] ?? 0) > 0) {
    streak++;
    day = shiftDate(day, -1);
  }
  const weekDays = weekDates(nowIl).filter((d) => (log[d] ?? 0) > 0).length;
  return { doneToday: minutes > 0, minutes, streak, weekDays };
}

/** Which message is due now? Returns { kind, key } or null. A slot is sent once, even if the run is late. */
export function dueMessage(state, nowIl) {
  const sent = state.sent ?? {};
  const key = (k) => `${nowIl.date}:${k}`;
  const h = nowIl.hour;
  if (nowIl.dow === 5 && h >= WEEKLY_HOUR && h < EVENING_HOUR && !sent[key('weekly')])
    return { kind: 'weekly', key: key('weekly') };
  if (h >= EVENING_HOUR && !sent[key('evening')]) return { kind: 'evening', key: key('evening') };
  const slot = [...REMINDER_HOURS].reverse().find((s) => h >= s);
  if (slot !== undefined && h < EVENING_HOUR && !sent[key(`r${slot}`)])
    return { kind: 'reminder', key: key(`r${slot}`) };
  if (h >= MORNING_HOUR && h < REMINDER_HOURS[0] && !sent[key('morning')])
    return { kind: 'morning', key: key('morning') };
  // Morning is skipped if the first run of the day came late (a reminder covers it).
  return null;
}

const dots = (n, goal) => '🟢'.repeat(Math.min(n, goal)) + '⚪'.repeat(Math.max(0, goal - n));

function sportLine(s) {
  if (s.trainedToday)
    return `🏋️ ספורט: התאמנת היום ✅ (${s.count} מתוך ${SPORT_GOAL} השבוע ${dots(s.count, SPORT_GOAL)})`;
  if (s.need === 0) return `🏋️ ספורט: יעד השבוע הושלם 🎉 (${s.count} אימונים). אימון נוסף הוא בונוס.`;
  const days = s.daysLeft === 1 ? 'נשאר יום אחד' : `נשארו ${s.daysLeft} ימים`;
  return `🏋️ ספורט: ${s.count} מתוך ${SPORT_GOAL} ${dots(s.count, SPORT_GOAL)} – ${days}${s.urgent ? ', וצריך להתאמן היום!' : '.'}`;
}

function englishLine(e) {
  const streak = e.streak > 1 ? ` 🔥 רצף ${e.streak} ימים` : '';
  return e.doneToday ? `📚 אנגלית: ${e.minutes} דקות היום ✅${streak}` : `📚 אנגלית: עוד לא היום.${streak}`;
}

/** Tap-only answers: sport yes/no, and how many minutes of English. */
export function buttons(s, e) {
  const rows = [];
  if (!s.trainedToday) {
    const row = [{ text: '💪 התאמנתי', callback_data: 'trained' }];
    if (!s.skippedToday && s.need > 0 && !s.urgent) row.push({ text: '😴 לא היום', callback_data: 'skip' });
    rows.push(row);
  } else rows.push([{ text: '↩️ ביטול אימון', callback_data: 'undo' }]);
  if (!e.doneToday) {
    rows.push([10, 20, 30, 45].map((m) => ({ text: `📚 ${m} דק׳`, callback_data: `en:${m}` })));
  } else rows.push([{ text: '↩️ ביטול אנגלית', callback_data: 'en:0' }]);
  return { inline_keyboard: rows };
}

/** Text for a message kind, or null when nothing is worth saying (reminders stay quiet when all is done). */
export function compose(kind, s, e) {
  const body = [sportLine(s), englishLine(e)].join('\n');
  const sportPending = !s.trainedToday && s.need > 0 && !s.skippedToday;
  const englishPending = !e.doneToday;
  if (kind === 'status') return `המצב כרגע 📍\n\n${body}`;
  if (kind === 'morning') return `בוקר טוב! ☀️ היעדים להיום:\n\n${body}\n\nכשתסיימי, לחצי על הכפתורים 👇`;
  if (kind === 'reminder') {
    if (!sportPending && !englishPending) return null;
    return `תזכורת קטנה ⏰ מה עשית עד עכשיו?\n\n${body}`;
  }
  if (kind === 'evening')
    return `סיכום היום 🌙 מה עשית היום?\n\n${body}\n\n${s.trainedToday && e.doneToday ? 'יום מצוין, כל הכבוד!' : 'מחר ממשיכים, צעד קטן כל יום.'}`;
  if (kind === 'weekly') {
    const ok = s.need === 0;
    return `סיכום שבועי 📊\n\n${body}\n\n${ok ? 'עמדת ביעד השבוע, כל הכבוד! 🎉' : `חסרים עוד ${s.need} אימונים ליעד – יש עוד ${s.daysLeft} ימים.`}`;
  }
  return null;
}

export function pruneSent(sent, nowIl) {
  const min = shiftDate(nowIl.date, -7);
  return Object.fromEntries(Object.entries(sent ?? {}).filter(([k]) => k.slice(0, 10) >= min));
}
