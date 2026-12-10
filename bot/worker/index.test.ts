import { beforeEach, describe, expect, it, vi } from 'vitest';
// @ts-expect-error plain .mjs module without types
import { Bot } from './index.mjs';

type Call = { method: string; body: Record<string, unknown> };
let calls: Call[];
let store: Map<string, unknown>;

const bot = () =>
  new Bot(
    {
      storage: {
        get: async (k: string) => store.get(k),
        put: async (k: string, v: unknown) => void store.set(k, structuredClone(v)),
      },
    },
    { TELEGRAM_TOKEN: 't' },
  );
const post = (b: { fetch: (r: Request) => Promise<Response> }, path: string, body?: unknown) =>
  b.fetch(new Request(`https://bot${path}`, { method: 'POST', body: body ? JSON.stringify(body) : undefined }));
const msg = (text: string) => ({ message: { chat: { id: 5 }, text } });
const tap = (data: string) => ({ callback_query: { id: 'c', data, message: { chat: { id: 5 }, message_id: 9 } } });
type S = {
  chatId: number;
  trainings: string[];
  english: Record<string, number>;
  tasks: { items: { title: string; done: boolean }[] };
};
const state = () => store.get('state') as S;

beforeEach(() => {
  calls = [];
  store = new Map();
  vi.stubGlobal('fetch', async (url: string, init: { body: string }) => {
    calls.push({ method: String(url).split('/').pop()!, body: JSON.parse(init.body) });
    return Response.json({ ok: true, result: true });
  });
});

describe('goals bot worker', () => {
  it('claims the bot on the first /start and ignores strangers', async () => {
    const b = bot();
    await post(b, '/update', { message: { chat: { id: 99 }, text: 'hi' } });
    expect(calls).toHaveLength(0);
    await post(b, '/update', msg('/start'));
    expect(state().chatId).toBe(5);
    expect(calls.at(-1)!.method).toBe('sendMessage');
    await post(b, '/update', { message: { chat: { id: 99 }, text: '/start' } });
    expect(state().chatId).toBe(5);
  });

  it('records taps, answers the button and edits the message', async () => {
    const b = bot();
    await post(b, '/update', msg('/start'));
    calls = [];
    await post(b, '/update', tap('trained'));
    await post(b, '/update', tap('en:20'));
    expect(calls.map((c) => c.method)).toEqual([
      'answerCallbackQuery',
      'editMessageText',
      'answerCallbackQuery',
      'editMessageText',
    ]);
    const today = Object.keys(state().english)[0];
    expect(state().trainings).toEqual([today]);
    expect(state().english[today]).toBe(20);
  });

  it('adds tasks after "+" and lets her tick them', async () => {
    const b = bot();
    await post(b, '/update', msg('/start'));
    await post(b, '/update', msg('+ לקנות חלב\nלהתקשר'));
    expect(state().tasks.items.map((i) => i.title)).toEqual(['לקנות חלב', 'להתקשר']);
    await post(b, '/update', tap('t:1'));
    expect(state().tasks.items[1].done).toBe(true);
  });

  it('does not lose quick taps that arrive together', async () => {
    const b = bot();
    await post(b, '/update', msg('/start'));
    await post(b, '/update', msg('+ א\nב\nג'));
    await Promise.all([post(b, '/update', tap('t:0')), post(b, '/update', tap('t:1')), post(b, '/update', tap('t:2'))]);
    expect(state().tasks.items.every((i) => i.done)).toBe(true);
  });

  it('tick sends nothing without a chat and never crashes the request', async () => {
    const b = bot();
    const res = await post(b, '/tick');
    expect(res.status).toBe(200);
    expect(calls).toHaveLength(0);
  });
});
