// Telegram goals bot as a Cloudflare Worker. Telegram posts every tap and message to /telegram (webhook), a cron
// triggers the scheduled messages, and one Durable Object ("Bot") does all the work one request at a time.
// Secrets: TELEGRAM_TOKEN, WEBHOOK_SECRET; optional NUTRITION_URL, NUTRITION_TOKEN (nutrition app, read-only).
import {
  addTasks,
  buildCtx,
  buttons,
  compose,
  dueMessage,
  israelNow,
  pruneByDate,
  pruneSent,
  rollTasks,
  weekDates,
} from '../lib.mjs';

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    const bot = env.BOT.get(env.BOT.idFromName('main'));

    if (url.pathname === '/telegram' && req.method === 'POST') {
      if (req.headers.get('X-Telegram-Bot-Api-Secret-Token') !== env.WEBHOOK_SECRET)
        return new Response('no', { status: 401 });
      return bot.fetch(new Request('https://bot/update', { method: 'POST', body: await req.text() }));
    }
    if (url.pathname === '/setup') {
      // Open once after deploying: tells Telegram to send everything to this Worker.
      if (!env.WEBHOOK_SECRET || url.searchParams.get('key') !== env.WEBHOOK_SECRET)
        return new Response('no', { status: 401 });
      const res = await telegram(env, 'setWebhook', {
        url: `${url.origin}/telegram`,
        secret_token: env.WEBHOOK_SECRET,
        allowed_updates: ['message', 'callback_query'],
        drop_pending_updates: false,
      });
      return Response.json(res);
    }
    return new Response('goals bot is running');
  },

  async scheduled(_event, env) {
    await env.BOT.get(env.BOT.idFromName('main')).fetch(new Request('https://bot/tick', { method: 'POST' }));
  },
};

async function telegram(env, method, body) {
  const token = (env.TELEGRAM_TOKEN ?? '').trim();
  const res = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return res.json();
}

/** One read-only get_day call to the nutrition app (MCP over HTTP). Returns null when anything goes wrong. */
async function nutritionDay(env, date) {
  const url = (env.NUTRITION_URL ?? '').trim();
  const token = (env.NUTRITION_TOKEN ?? '').trim();
  if (!url || !token) return null;
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'get_day', arguments: { date } },
      }),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const raw = await res.text();
    const data =
      raw.startsWith('event:') || raw.startsWith('data:')
        ? raw
            .split('\n')
            .find((l) => l.startsWith('data:'))
            .slice(5)
        : raw;
    const json = JSON.parse(data);
    const out = json.result?.structuredContent ?? JSON.parse(json.result?.content?.[0]?.text ?? 'null');
    const day = out?.result ?? out;
    if (!day?.totals || !day?.goals) throw new Error('unexpected answer');
    return {
      proteinG: day.totals.proteinG ?? 0,
      calories: day.totals.calories ?? 0,
      goalProtein: day.goals.proteinG,
      goalCalories: day.goals.calories,
    };
  } catch (err) {
    console.error(`Nutrition app unavailable (${err.message}); using the buttons instead.`);
    return null;
  }
}

export class Bot {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
    this.queue = Promise.resolve(); // requests run strictly one after another
  }

  fetch(req) {
    const run = this.queue.then(() => this.handle(req));
    this.queue = run.catch(() => {});
    return run.catch((err) => {
      console.error(err);
      return new Response('error', { status: 200 }); // 200 so Telegram does not retry forever
    });
  }

  async handle(req) {
    const path = new URL(req.url).pathname;
    const state = (await this.ctx.storage.get('state')) ?? {};
    state.trainings = state.trainings ?? [];
    state.english = state.english ?? {};
    state.nutrition = state.nutrition ?? {};
    this.nowIl = israelNow();
    rollTasks(state, this.nowIl.date);

    if (path === '/update') await this.onUpdate(state, JSON.parse(await req.text()));
    else if (path === '/tick') await this.onTick(state);

    state.trainings = Object.keys(pruneByDate(Object.fromEntries(state.trainings.map((d) => [d, 1])), this.nowIl));
    state.english = pruneByDate(state.english, this.nowIl);
    state.nutrition = pruneByDate(state.nutrition, this.nowIl);
    state.sent = pruneSent(state.sent, this.nowIl);
    await this.ctx.storage.put('state', state);
    return new Response('ok');
  }

  /** Today's figures from the nutrition app (cached for a minute), or null to fall back to the buttons. */
  async nutritionToday(state) {
    const cache = state.nutritionCache;
    if (cache && Date.now() - cache.at < 60_000) return cache.api;
    const api = await nutritionDay(this.env, this.nowIl.date);
    state.nutritionCache = { at: Date.now(), api };
    return api;
  }

  makeCtx(state, api) {
    return buildCtx(state, this.nowIl, api);
  }

  async send(state, text, api) {
    await telegram(this.env, 'sendMessage', {
      chat_id: state.chatId,
      text,
      reply_markup: buttons(this.makeCtx(state, api)),
    });
  }

  applyAction(state, action) {
    const today = this.nowIl.date;
    const nutrition = (state.nutrition[today] = state.nutrition[today] ?? {});
    if (action === 'trained') {
      if (!state.trainings.includes(today)) state.trainings.push(today);
    } else if (action === 'undo') state.trainings = state.trainings.filter((d) => d !== today);
    else if (action === 'skip') state.skippedDate = today;
    else if (action.startsWith('en:')) {
      const minutes = Number(action.slice(3));
      if (minutes > 0) state.english[today] = minutes;
      else delete state.english[today];
    } else if (action.startsWith('np:') || action.startsWith('nc:')) {
      const key = action.startsWith('np:') ? 'protein' : 'calories';
      const v = action.slice(3);
      if (v === 'x') delete nutrition[key];
      else nutrition[key] = v === '1';
    } else if (action.startsWith('t:')) {
      const item = state.tasks.items[Number(action.slice(2))];
      if (item) item.done = !item.done;
    }
  }

  async onUpdate(state, u) {
    const message = u.message ?? u.callback_query?.message;
    const chat = message?.chat?.id;
    if (!chat) return;
    if (!state.chatId && (u.message?.text ?? '').startsWith('/start')) state.chatId = chat; // first /start claims the bot
    if (chat !== state.chatId) return; // ignore everyone else

    if (u.callback_query) {
      // Stop the spinner on the button right away, then update the message.
      await telegram(this.env, 'answerCallbackQuery', { callback_query_id: u.callback_query.id });
      this.applyAction(state, u.callback_query.data);
      const api = await this.nutritionToday(state);
      const edit = await telegram(this.env, 'editMessageText', {
        chat_id: chat,
        message_id: message.message_id,
        text: compose('status', this.makeCtx(state, api)),
        reply_markup: buttons(this.makeCtx(state, api)),
      });
      if (!edit.ok && !String(edit.description).includes('not modified'))
        await this.send(state, compose('status', this.makeCtx(state, api)), api);
      return;
    }

    const text = (u.message?.text ?? '').trim();
    if (!text) return;
    const api = await this.nutritionToday(state);
    const wantsTasks = text.startsWith('+') || state.awaitingTasks === this.nowIl.date;
    const added = !text.startsWith('/') && wantsTasks ? addTasks(state, text) : 0;
    if (added > 0) {
      state.awaitingTasks = null;
      await this.send(
        state,
        `הוספתי ${added} ${added === 1 ? 'מטלה' : 'מטלות'} 📝 לסימון, לחצי עליהן.\n\n${compose('status', this.makeCtx(state, api))}`,
        api,
      );
    } else {
      const hello = text.startsWith('/start')
        ? 'היי! אני אשאל אותך כמה פעמים ביום מה עשית, ובבוקר גם על המטלות. הכול בלחיצה על כפתור.\n\n'
        : '';
      await this.send(state, hello + compose('status', this.makeCtx(state, api)), api);
    }
  }

  async onTick(state) {
    if (!state.chatId) return;
    const due = dueMessage(state, this.nowIl);
    if (!due) return;
    let api = await this.nutritionToday(state);
    if (api && due.kind === 'weekly') {
      // The weekly summary counts the days of this week that reached the goals.
      const days = await Promise.all(
        weekDates(this.nowIl).map((d) => (d === this.nowIl.date ? api : nutritionDay(this.env, d))),
      );
      api = {
        ...api,
        weekProtein: days.filter((d) => d && d.proteinG >= d.goalProtein).length,
        weekCalories: days.filter((d) => d && d.calories > 0 && d.calories <= d.goalCalories).length,
      };
    }
    const text = compose(due.kind, this.makeCtx(state, api));
    if (text) await this.send(state, text, api);
    if (due.kind === 'morning') state.awaitingTasks = this.nowIl.date; // her next message adds tasks
    state.sent = { ...state.sent, [due.key]: true };
  }
}
