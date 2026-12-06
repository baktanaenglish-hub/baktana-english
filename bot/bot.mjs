// Telegram goals bot: asks what she did (tap buttons), keeps the day's task list and sends the day's messages.
// Runs once per invocation (GitHub Actions cron); state lives in bot/state.json. See bot/README.md.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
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
} from './lib.mjs';

const TELEGRAM_TOKEN = (process.env.TELEGRAM_TOKEN ?? '').trim();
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
  if (!json.ok) {
    if (res.status === 404) throw new Error('Telegram rejected the token (404). Copy it again from @BotFather.');
    throw new Error(`Telegram ${method}: ${json.description}`);
  }
  return json.result;
};

const state = existsSync(STATE_FILE) ? JSON.parse(readFileSync(STATE_FILE, 'utf8')) : {};
state.trainings = state.trainings ?? [];
state.english = state.english ?? {};
state.nutrition = state.nutrition ?? {};
const nowIl = israelNow();
rollTasks(state, nowIl.date);

const ctx = () => buildCtx(state, nowIl);
const send = (text) => tg('sendMessage', { chat_id: state.chatId, text, reply_markup: buttons(ctx()) });

/** Updates the message whose button she tapped, so old messages never show stale buttons. */
async function refresh(message, prefix = '') {
  const c = ctx();
  try {
    await tg('editMessageText', {
      chat_id: message.chat.id,
      message_id: message.message_id,
      text: prefix + compose('status', c),
      reply_markup: buttons(c),
    });
  } catch (err) {
    if (!String(err.message).includes('not modified')) await send(prefix + compose('status', c));
  }
}

function applyAction(action) {
  const today = nowIl.date;
  const nutrition = (state.nutrition[today] = state.nutrition[today] ?? {});
  if (action === 'trained' && !state.trainings.includes(today)) state.trainings.push(today);
  else if (action === 'undo') state.trainings = state.trainings.filter((d) => d !== today);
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

// 1. Handle what she tapped or typed since the last run.
const updates = await tg('getUpdates', { offset: state.offset ? state.offset + 1 : undefined, timeout: 0 });
for (const u of updates) {
  state.offset = u.update_id;
  const chat = (u.message ?? u.callback_query?.message)?.chat?.id;
  if (!chat) continue;
  if (!state.chatId && (u.message?.text ?? '').startsWith('/start')) state.chatId = chat; // first /start claims the bot
  if (chat !== state.chatId) continue; // ignore everyone else

  if (u.callback_query) {
    applyAction(u.callback_query.data);
    await tg('answerCallbackQuery', { callback_query_id: u.callback_query.id });
    await refresh(u.callback_query.message);
  } else if (u.message?.text) {
    const text = u.message.text.trim();
    const wantsTasks = text.startsWith('+') || state.awaitingTasks === nowIl.date;
    const added = !text.startsWith('/') && wantsTasks ? addTasks(state, text) : 0;
    if (added > 0) {
      state.awaitingTasks = null;
      await send(
        `הוספתי ${added} ${added === 1 ? 'מטלה' : 'מטלות'} 📝 לסימון, לחצי עליהן.\n\n${compose('status', ctx())}`,
      );
    } else {
      const hello = text.startsWith('/start')
        ? 'היי! אני אשאל אותך כמה פעמים ביום מה עשית, ובבוקר גם על המטלות. הכול בלחיצה על כפתור.\n\n'
        : '';
      await send(hello + compose('status', ctx()));
    }
  }
}

// 2. Send the scheduled message that is due, if any.
if (state.chatId) {
  const due = dueMessage(state, nowIl);
  if (due) {
    const text = compose(due.kind, ctx());
    if (text) await send(text);
    if (due.kind === 'morning') state.awaitingTasks = nowIl.date; // her next message adds tasks
    state.sent = { ...state.sent, [due.key]: true };
  }
  state.sent = pruneSent(state.sent, nowIl);
} else {
  console.log('No chat yet: send /start to the bot in Telegram.');
}

// Keep the file small.
const cutoff = pruneByDate(Object.fromEntries(state.trainings.map((d) => [d, 1])), nowIl);
state.trainings = Object.keys(cutoff);
state.english = pruneByDate(state.english, nowIl);
state.nutrition = pruneByDate(state.nutrition, nowIl);
writeFileSync(STATE_FILE, JSON.stringify(state, null, 2) + '\n');
