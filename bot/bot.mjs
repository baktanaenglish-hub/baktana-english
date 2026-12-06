// Telegram goals bot: asks what she did (tap buttons) and sends the day's messages.
// Runs once per invocation (GitHub Actions cron); state lives in bot/state.json. See bot/README.md.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { buttons, compose, dueMessage, englishStatus, israelNow, pruneSent, sportStatus } from './lib.mjs';

const { TELEGRAM_TOKEN } = process.env;
if (!TELEGRAM_TOKEN) {
  console.error('Missing TELEGRAM_TOKEN');
  process.exit(1);
}
const STATE_FILE = new URL('./state.json', import.meta.url);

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

const state = existsSync(STATE_FILE) ? JSON.parse(readFileSync(STATE_FILE, 'utf8')) : {};
state.trainings = state.trainings ?? [];
state.english = state.english ?? {};
const nowIl = israelNow();

const status = () => ({ s: sportStatus(state, nowIl), e: englishStatus(state, nowIl) });
const send = (text) =>
  tg('sendMessage', { chat_id: state.chatId, text, reply_markup: buttons(...Object.values(status())) });

// 1. Handle what she tapped or typed since the last run.
const updates = await tg('getUpdates', { offset: state.offset ? state.offset + 1 : undefined, timeout: 0 });
for (const u of updates) {
  state.offset = u.update_id;
  const chat = (u.message ?? u.callback_query?.message)?.chat?.id;
  if (!chat) continue;
  if (!state.chatId && (u.message?.text ?? '').startsWith('/start')) state.chatId = chat; // first /start claims the bot
  if (chat !== state.chatId) continue; // ignore everyone else

  if (u.callback_query) {
    const action = u.callback_query.data;
    if (action === 'trained' && !state.trainings.includes(nowIl.date)) state.trainings.push(nowIl.date);
    if (action === 'undo') state.trainings = state.trainings.filter((d) => d !== nowIl.date);
    if (action === 'skip') state.skippedDate = nowIl.date;
    if (action.startsWith('en:')) {
      const minutes = Number(action.slice(3));
      if (minutes > 0) state.english[nowIl.date] = minutes;
      else delete state.english[nowIl.date];
    }
    await tg('answerCallbackQuery', { callback_query_id: u.callback_query.id });
    const { s, e } = status();
    await send(`נרשם 👍\n\n${compose('status', s, e)}`);
  } else if (u.message?.text) {
    const { s, e } = status();
    const hello = u.message.text.startsWith('/start')
      ? 'היי! אני אשאל אותך כמה פעמים ביום מה עשית. רק ללחוץ על כפתור.\n\n'
      : '';
    await send(hello + compose('status', s, e));
  }
}

// 2. Send the scheduled message that is due, if any.
if (state.chatId) {
  const due = dueMessage(state, nowIl);
  if (due) {
    const { s, e } = status();
    const text = compose(due.kind, s, e);
    if (text) await send(text);
    state.sent = { ...state.sent, [due.key]: true };
  }
  state.sent = pruneSent(state.sent, nowIl);
} else {
  console.log('No chat yet: send /start to the bot in Telegram.');
}

// Keep the file small: drop trainings from before this year.
const cutoff = nowIl.date.slice(0, 4) + '-01-01';
state.trainings = state.trainings.filter((d) => d >= cutoff).slice(-400);
writeFileSync(STATE_FILE, JSON.stringify(state, null, 2) + '\n');
