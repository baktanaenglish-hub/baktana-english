// Pure logic of the daily goals bot: dates in Israel time, goals (sport, English, nutrition, tasks), which messages are due.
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

/**
 * Nutrition. With `api` (today's figures from the nutrition app: { proteinG, calories, goalProtein, goalCalories,
 * weekProtein?, weekCalories? }) the answers come from the app; otherwise from the buttons:
 * state.nutrition[date] = { protein, calories }, each true / false, or missing (not answered yet).
 */
export function nutritionStatus(state, nowIl, api = null) {
  if (api) {
    const late = nowIl.hour >= EVENING_HOUR;
    const logged = api.calories > 0;
    return {
      linked: true,
      logged,
      proteinG: api.proteinG,
      goalProtein: api.goalProtein,
      caloriesTotal: api.calories,
      goalCalories: api.goalCalories,
      // Protein is met as soon as the goal is reached; calories can only be judged once the day is over.
      protein: api.proteinG >= api.goalProtein ? true : late && logged ? false : null,
      calories: api.calories > api.goalCalories ? false : late && logged ? true : null,
      weekProtein: api.weekProtein ?? 0,
      weekCalories: api.weekCalories ?? 0,
    };
  }
  const log = state.nutrition ?? {};
  const today = log[nowIl.date] ?? {};
  const week = weekDates(nowIl);
  const days = (key) => week.filter((d) => log[d]?.[key] === true).length;
  return {
    linked: false,
    protein: today.protein ?? null,
    calories: today.calories ?? null,
    weekProtein: days('protein'),
    weekCalories: days('calories'),
  };
}

export const MAX_TASKS = 15;

/** Splits a message into task titles: one per line, without bullets, "+" or numbering. */
export function parseTasks(text) {
  return String(text)
    .split('\n')
    .map((l) => l.replace(/^\s*(?:[+\-•*]|\d+[.)])\s*/, '').trim())
    .filter((l) => l && !l.startsWith('/'))
    .map((l) => l.slice(0, 80));
}

/** A new day: finished tasks disappear, unfinished ones carry over. */
export function rollTasks(state, date) {
  const tasks = state.tasks ?? { date, items: [] };
  if (tasks.date !== date) tasks.items = tasks.items.filter((i) => !i.done);
  tasks.date = date;
  state.tasks = tasks;
}

export function addTasks(state, text) {
  const room = MAX_TASKS - state.tasks.items.length;
  const titles = parseTasks(text).slice(0, Math.max(0, room));
  for (const title of titles) state.tasks.items.push({ title, done: false });
  return titles.length;
}

export function tasksStatus(state) {
  const items = state.tasks?.items ?? [];
  const done = items.filter((i) => i.done).length;
  return { items, done, total: items.length, pending: items.length - done };
}

/** Everything the messages and buttons are built from. */
export function buildCtx(state, nowIl, nutritionApi = null) {
  return {
    nowIl,
    s: sportStatus(state, nowIl),
    e: englishStatus(state, nowIl),
    n: nutritionStatus(state, nowIl, nutritionApi),
    t: tasksStatus(state),
  };
}

/** Drops entries of a date-keyed object older than `days` days. */
export function pruneByDate(obj, nowIl, days = 120) {
  const min = shiftDate(nowIl.date, -days);
  return Object.fromEntries(Object.entries(obj ?? {}).filter(([d]) => d >= min));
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

const mark = (v) => (v === true ? '✅' : v === false ? '❌' : '⏳');

function nutritionLine(n) {
  if (!n.linked) return `🥗 תזונה: חלבון ${mark(n.protein)} · קלוריות ${mark(n.calories)}`;
  const g = (v) => Math.round(v);
  const note = n.logged ? '' : '\n   (עוד לא נרשם אוכל באפליקציית התזונה)';
  return `🥗 תזונה: חלבון ${g(n.proteinG)}/${g(n.goalProtein)} גרם ${mark(n.protein)} · קלוריות ${g(n.caloriesTotal)}/${g(n.goalCalories)} ${mark(n.calories)}${note}`;
}

function tasksLines(t) {
  if (t.total === 0) return '📝 מטלות: אין עדיין. להוספה כתבי: + שם המטלה';
  return `📝 מטלות: ${t.done} מתוך ${t.total} (לסימון, לחצי עליהן למטה)`;
}

const cut = (s, n = 28) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** Tap-only answers: sport, English minutes, protein, calories, and one button per task. */
export function buttons({ s, e, n, t }) {
  const rows = [];
  const undo = [];
  if (!s.trainedToday) {
    const row = [{ text: '💪 התאמנתי', callback_data: 'trained' }];
    if (!s.skippedToday && s.need > 0 && !s.urgent) row.push({ text: '😴 לא היום', callback_data: 'skip' });
    rows.push(row);
  } else undo.push({ text: '↩️ אימון', callback_data: 'undo' });
  if (!e.doneToday) rows.push([10, 20, 30, 45].map((m) => ({ text: `📚 ${m} דק׳`, callback_data: `en:${m}` })));
  else undo.push({ text: '↩️ אנגלית', callback_data: 'en:0' });
  if (!n.linked && n.protein === null)
    rows.push([
      { text: '🥩 חלבון הושג ✅', callback_data: 'np:1' },
      { text: '🥩 חסר ❌', callback_data: 'np:0' },
    ]);
  else if (!n.linked) undo.push({ text: '↩️ חלבון', callback_data: 'np:x' });
  if (!n.linked && n.calories === null)
    rows.push([
      { text: '🔥 קלוריות בטווח ✅', callback_data: 'nc:1' },
      { text: '🔥 חריגה ❌', callback_data: 'nc:0' },
    ]);
  else if (!n.linked) undo.push({ text: '↩️ קלוריות', callback_data: 'nc:x' });
  t.items.forEach((item, i) => {
    rows.push([{ text: `${item.done ? '☑️' : '⬜'} ${cut(item.title)}`, callback_data: `t:${i}` }]);
  });
  if (undo.length) rows.push(undo);
  return { inline_keyboard: rows };
}

const ASK_TASKS = 'יש מטלות להיום? כתבי אותן בהודעה אחת, כל מטלה בשורה נפרדת, ואני אסדר אותן לסימון. (או: + מטלה אחת)';

/** Text for a message kind, or null when nothing is worth saying (reminders stay quiet when all is done). */
export function compose(kind, { nowIl, s, e, n, t }) {
  const body = [sportLine(s), englishLine(e), nutritionLine(n), tasksLines(t)].join('\n');
  const sportPending = !s.trainedToday && s.need > 0 && !s.skippedToday;
  const eveningHour = nowIl.hour >= REMINDER_HOURS[REMINDER_HOURS.length - 1];
  const nutritionPending =
    eveningHour && (n.linked ? !n.logged || n.protein === null : n.protein === null || n.calories === null);
  if (kind === 'status') return `המצב כרגע 📍\n\n${body}`;
  if (kind === 'morning') return `בוקר טוב! ☀️ היעדים להיום:\n\n${body}\n\n${ASK_TASKS}`;
  if (kind === 'reminder') {
    if (!sportPending && e.doneToday && t.pending === 0 && !nutritionPending) return null;
    return `תזכורת קטנה ⏰ מה עשית עד עכשיו?\n\n${body}`;
  }
  if (kind === 'evening') {
    const ok =
      (s.trainedToday || s.need === 0) && e.doneToday && t.pending === 0 && n.protein !== false && n.calories !== false;
    return `סיכום היום 🌙 מה עשית היום?\n\n${body}\n\n${ok ? 'יום מצוין, כל הכבוד!' : 'מחר ממשיכים, צעד קטן כל יום.'}`;
  }
  if (kind === 'weekly') {
    const sport =
      s.need === 0
        ? 'עמדת ביעד האימונים, כל הכבוד! 🎉'
        : `חסרים עוד ${s.need} אימונים ליעד – יש עוד ${s.daysLeft} ימים.`;
    return `סיכום שבועי 📊\n\n${body}\n\n🥗 השבוע: חלבון ${n.weekProtein} ימים, קלוריות ${n.weekCalories} ימים\n📚 אנגלית: ${e.weekDays} ימים\n\n${sport}`;
  }
  return null;
}

export function pruneSent(sent, nowIl) {
  const min = shiftDate(nowIl.date, -7);
  return Object.fromEntries(Object.entries(sent ?? {}).filter(([k]) => k.slice(0, 10) >= min));
}
