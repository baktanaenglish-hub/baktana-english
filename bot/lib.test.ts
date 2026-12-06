import { describe, expect, it } from 'vitest';
// @ts-expect-error plain .mjs module without types
import {
  addTasks,
  buildCtx,
  buttons,
  compose,
  dueMessage,
  parseTasks,
  rollTasks,
  sportStatus,
  weekDates,
} from './lib.mjs';

// Wed 2026-12-09, 10:00 in Israel (UTC+2 in winter)
const wed = { date: '2026-12-09', hour: 10, dow: 3 };
const fresh = (extra = {}) => {
  const state: Record<string, unknown> = { ...extra };
  rollTasks(state, wed.date);
  return state;
};

describe('sport and schedule', () => {
  it('lists the week from Sunday', () => {
    expect(weekDates(wed)).toEqual(['2026-12-06', '2026-12-07', '2026-12-08', '2026-12-09']);
  });

  it('counts trainings of this week only and flags urgency', () => {
    const s = sportStatus({ trainings: ['2026-12-05', '2026-12-07'] }, wed);
    expect(s).toMatchObject({ count: 1, need: 2, daysLeft: 4, urgent: false });
    const fri = { date: '2026-12-11', hour: 10, dow: 5 };
    expect(sportStatus({ trainings: ['2026-12-06'] }, fri).urgent).toBe(true);
  });

  it('sends each slot once', () => {
    expect(dueMessage({}, wed)?.kind).toBe('morning');
    expect(dueMessage({ sent: { '2026-12-09:morning': true } }, wed)).toBeNull();
    expect(dueMessage({}, { ...wed, hour: 16 })?.key).toBe('2026-12-09:r16');
    expect(dueMessage({}, { ...wed, hour: 22 })?.kind).toBe('evening');
  });
});

describe('English and nutrition', () => {
  it('stays quiet in a reminder when everything is done', () => {
    const state = fresh({
      trainings: ['2026-12-09', '2026-12-07', '2026-12-06'],
      english: { '2026-12-09': 20, '2026-12-08': 10 },
      nutrition: { '2026-12-09': { protein: true, calories: true } },
    });
    const ctx = buildCtx(state, { ...wed, hour: 19 });
    expect(compose('reminder', ctx)).toBeNull();
    expect(compose('evening', ctx)).toContain('יום מצוין');
    expect(ctx.e).toMatchObject({ doneToday: true, minutes: 20, streak: 2, weekDays: 2 });
  });

  it('English streak survives a day that has not been reported yet', () => {
    const ctx = buildCtx(fresh({ english: { '2026-12-08': 15, '2026-12-07': 15 } }), wed);
    expect(ctx.e).toMatchObject({ doneToday: false, streak: 2 });
  });

  it('asks about nutrition in the evening reminder only', () => {
    const state = fresh({ trainings: ['2026-12-09'], english: { '2026-12-09': 10 } });
    expect(compose('reminder', buildCtx(state, { ...wed, hour: 16 }))).toBeNull();
    expect(compose('reminder', buildCtx(state, { ...wed, hour: 19 }))).toContain('חלבון');
  });

  it('counts nutrition days in the week', () => {
    const state = fresh({
      nutrition: { '2026-12-08': { protein: true, calories: false }, '2026-12-09': { protein: true, calories: true } },
    });
    expect(buildCtx(state, wed).n).toMatchObject({ weekProtein: 2, weekCalories: 1 });
  });
});

describe('nutrition from the app', () => {
  const api = { proteinG: 126.5, calories: 1511, goalProtein: 120, goalCalories: 1700 };

  it('marks protein met right away and judges calories only late in the day', () => {
    const noon = buildCtx(fresh(), wed, api).n;
    expect(noon).toMatchObject({ linked: true, protein: true, calories: null });
    const night = buildCtx(fresh(), { ...wed, hour: 22 }, api).n;
    expect(night.calories).toBe(true);
    expect(buildCtx(fresh(), wed, { ...api, calories: 1800 }).n.calories).toBe(false);
  });

  it('shows figures, no nutrition buttons, and a hint when nothing was logged', () => {
    const ctx = buildCtx(fresh(), wed, api);
    expect(compose('status', ctx)).toContain('חלבון 127/120 גרם');
    const data = buttons(ctx)
      .inline_keyboard.flat()
      .map((b: { callback_data: string }) => b.callback_data);
    expect(data.some((d: string) => d.startsWith('np:') || d.startsWith('nc:'))).toBe(false);
    const empty = buildCtx(fresh(), { ...wed, hour: 19 }, { ...api, proteinG: 0, calories: 0 });
    expect(compose('status', empty)).toContain('עוד לא נרשם אוכל');
    expect(compose('reminder', empty)).toContain('תזכורת');
  });
});

describe('tasks', () => {
  it('parses one task per line without bullets', () => {
    expect(parseTasks('+ לקנות חלב\n- להתקשר לרופא\n3. לשלוח קורות חיים\n\n/start')).toEqual([
      'לקנות חלב',
      'להתקשר לרופא',
      'לשלוח קורות חיים',
    ]);
  });

  it('carries unfinished tasks to the next day and drops finished ones', () => {
    const state: Record<string, unknown> = fresh();
    addTasks(state, 'א\nב');
    (state.tasks as { items: { done: boolean }[] }).items[0].done = true;
    rollTasks(state, '2026-12-10');
    expect((state.tasks as { items: { title: string }[] }).items.map((i) => i.title)).toEqual(['ב']);
  });

  it('shows one button per task and a morning question', () => {
    const state: Record<string, unknown> = fresh();
    addTasks(state, 'א\nב');
    const ctx = buildCtx(state, wed);
    const data = buttons(ctx)
      .inline_keyboard.flat()
      .map((b: { callback_data: string }) => b.callback_data);
    expect(data).toEqual(expect.arrayContaining(['t:0', 't:1', 'np:1', 'nc:0', 'en:20', 'trained']));
    expect(compose('morning', ctx)).toContain('יש מטלות להיום?');
  });
});
