// Telegram goals bot: reads English progress from Supabase, tracks sport by button taps, sends the day's messages.
// Runs once per invocation (GitHub Actions cron). See bot/README.md.
import { buttons, compose, dueMessage, englishStatus, israelNow, pruneSent, sportStatus } from './lib.mjs';

const { TELEGRAM_TOKEN, SUPABASE_URL, SUPABASE_SERVICE_KEY, ENGLISH_USER_ID, TELEGRAM_CHAT_ID } = process.env;
if (!TELEGRAM_TOKEN || !SUPABASE_URL || !SUPABASE_SERVICE_KEY) {
  console.error('Missing TELEGRAM_TOKEN, SUPABASE_URL or SUPABASE_SERVICE_KEY');
  process.exit(1);
}

const sb = (path, init = {}) =>
  fetch(`${SUPABASE_URL.replace(/\/$/, '')}/rest/v1/${path}`, {
    ...init,
    headers: {
      apikey: SUPABASE_SERVICE_KEY,
      Authorization: `Bearer ${SUPABASE_SERVICE_KEY}`,
      'Content-Type': 'application/json',
      ...init.headers,
    },
  });

const tg = async (method, body) => {
  const res = await fetch(`https://api.telegram.org/bot${TELEGRAM_TOKEN}/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const json = await res.json();
  if (!json.ok) throw new Error(`Telegram ${method}: ${json.description}`);
  return json.result;
};

async function loadState() {
  const res = await sb('bot_state?id=eq.main&select=data');
  if (!res.ok) throw new Error(`bot_state read failed: ${res.status} (did you run bot/schema.sql?)`);
  return (await res.json())[0]?.data ?? {};
}

async function saveState(data) {
  const res = await sb('bot_state', {
    method: 'POST',
    headers: { Prefer: 'resolution=merge-duplicates' },
    body: JSON.stringify({ id: 'main', data, updated_at: new Date().toISOString() }),
  });
  if (!res.ok) throw new Error(`bot_state write failed: ${res.status}`);
}

async function loadEnglish() {
  if (!ENGLISH_USER_ID) return null;
  const res = await sb(`progress?user_id=eq.${encodeURIComponent(ENGLISH_USER_ID)}&select=data`);
  if (!res.ok) {
    console.error(`progress read failed: ${res.status}`);
    return null;
  }
  return (await res.json())[0]?.data ?? null;
}

const state = await loadState();
if (TELEGRAM_CHAT_ID) state.chatId = Number(TELEGRAM_CHAT_ID);
const nowIl = israelNow();
state.trainings = state.trainings ?? [];

async function status() {
  return { s: sportStatus(state, nowIl), e: englishStatus(await loadEnglish(), nowIl) };
}

async function send(text, s) {
  await tg('sendMessage', { chat_id: state.chatId, text, reply_markup: buttons(s) });
}

// 1. Handle what she tapped or typed since the last run.
const updates = await tg('getUpdates', { offset: state.offset ? state.offset + 1 : undefined, timeout: 0 });
for (const u of updates) {
  state.offset = u.update_id;
  const msg = u.message ?? u.callback_query?.message;
  const chat = msg?.chat?.id;
  if (!chat) continue;
  if (!state.chatId && (u.message?.text ?? '').startsWith('/start')) state.chatId = chat; // first /start claims the bot
  if (chat !== state.chatId) continue; // ignore everyone else

  if (u.callback_query) {
    const action = u.callback_query.data;
    if (action === 'trained' && !state.trainings.includes(nowIl.date)) state.trainings.push(nowIl.date);
    if (action === 'undo') state.trainings = state.trainings.filter((d) => d !== nowIl.date);
    if (action === 'skip') state.skippedDate = nowIl.date;
    await tg('answerCallbackQuery', { callback_query_id: u.callback_query.id });
    const { s, e } = await status();
    const text = compose('status', s, e);
    await send(action === 'trained' ? `כל הכבוד! 💪\n\n${text}` : text, s);
  } else if (u.message?.text) {
    const { s, e } = await status();
    const text = u.message.text.trim();
    if (text.startsWith('/start'))
      await send(`היי! אני אשלח לך כל בוקר את היעדים, ואזכיר בהמשך היום.\n\n${compose('status', s, e)}`, s);
    else await send(compose('status', s, e), s); // any other message = "how am I doing?"
  }
}

// 2. Send the scheduled message that is due, if any.
if (state.chatId) {
  const due = dueMessage(state, nowIl);
  if (due) {
    const { s, e } = await status();
    const text = compose(due.kind, s, e);
    if (text) await send(text, s);
    state.sent = { ...state.sent, [due.key]: true };
  }
  state.sent = pruneSent(state.sent, nowIl);
} else {
  console.log('No chat yet: send /start to the bot in Telegram.');
}

await saveState(state);
