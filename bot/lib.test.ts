import { describe, expect, it } from 'vitest';
// @ts-expect-error plain .mjs module without types
import { compose, dueMessage, englishStatus, sportStatus, weekDates } from './lib.mjs';

// Wed 2026-12-09, 10:00 in Israel (UTC+2 in winter)
const wed = { date: '2026-12-09', hour: 10, dow: 3 };

describe('bot logic', () => {
  it('lists the week from Sunday', () => {
    expect(weekDates(wed)).toEqual(['2026-12-06', '2026-12-07', '2026-12-08', '2026-12-09']);
  });

  it('counts trainings of this week only and flags urgency', () => {
    const s = sportStatus({ trainings: ['2026-12-05', '2026-12-07'] }, wed);
    expect(s.count).toBe(1);
    expect(s.need).toBe(2);
    expect(s.daysLeft).toBe(4);
    expect(s.urgent).toBe(false);
  });

  it('is urgent when the remaining days equal the trainings still needed', () => {
    const fri = { date: '2026-12-11', hour: 10, dow: 5 };
    expect(sportStatus({ trainings: ['2026-12-06'] }, fri).urgent).toBe(true);
  });

  it('sends each slot once', () => {
    expect(dueMessage({}, wed)?.kind).toBe('morning');
    expect(dueMessage({ sent: { '2026-12-09:morning': true } }, wed)).toBeNull();
    expect(dueMessage({}, { ...wed, hour: 16 })?.key).toBe('2026-12-09:r16');
    expect(dueMessage({}, { ...wed, hour: 22 })?.kind).toBe('evening');
  });

  it('stays quiet in a reminder when everything is done', () => {
    const s = sportStatus({ trainings: ['2026-12-09', '2026-12-07', '2026-12-06'] }, wed);
    const e = englishStatus({ english: { '2026-12-09': 20, '2026-12-08': 10 } }, wed);
    expect(compose('reminder', s, e)).toBeNull();
    expect(compose('evening', s, e)).toContain('יום מצוין');
    expect(e).toMatchObject({ doneToday: true, minutes: 20, streak: 2, weekDays: 2 });
  });

  it('English streak survives a day that has not been reported yet', () => {
    const e = englishStatus({ english: { '2026-12-08': 15, '2026-12-07': 15 } }, wed);
    expect(e).toMatchObject({ doneToday: false, streak: 2 });
  });
});
