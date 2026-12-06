-- State of the Telegram goals bot (bot/bot.mjs). Run once in the Supabase SQL Editor.
-- RLS is on with no policies: only the service role key (used by the bot) can read or write it.
create table if not exists public.bot_state (
  id text primary key,
  data jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);
alter table public.bot_state enable row level security;
