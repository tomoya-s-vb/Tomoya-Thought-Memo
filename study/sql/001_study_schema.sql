-- Tomoya Study（毎日の学習の記録）のテーブル。メモ・家計簿と同じ Supabase プロジェクトに置く。
-- Supabase には migration「study_schema」として適用済み。ここは記録用の写し。

-- 学習項目：あとからいくつでも足せる。並び順・色・最低ライン・目標を持つ。
create table public.study_items (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  name text not null,
  unit text not null default '',          -- 文・分・問 など
  minimum numeric,                        -- 最低ライン（1日あたり）。これ以上で「やった日」
  target numeric,                         -- 目標（1日あたり）
  color text not null default 's1',       -- 系列色（s1〜s8）
  note_hint text not null default '',     -- 成果の欄の案内（例：書いた英文）
  sort integer not null default 0,
  archived boolean not null default false,
  created_at timestamptz not null default now()
);

-- 報告：1回やるごとに1行。成果（書いた英文・わかったこと）を本文としてためる。
create table public.study_logs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  item_id uuid not null references public.study_items(id) on delete cascade,
  day date not null,                      -- やった日（端末の日付）
  start_time time,                        -- 始めた時刻（朝の部かどうかの判定に使う）
  amount numeric,                         -- 量（空なら「やった」だけ）
  note text not null default '',          -- 成果の本文
  rating smallint check (rating between 1 and 5),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index study_logs_user_day on public.study_logs (user_id, day);
create index study_logs_item on public.study_logs (item_id);

-- 設定：朝の締め時刻・週の目標日数・明日のメニューなど。
create table public.study_settings (
  user_id uuid primary key default auth.uid() references auth.users(id) on delete cascade,
  data jsonb not null default '{}',
  updated_at timestamptz not null default now()
);

alter table public.study_items enable row level security;
alter table public.study_logs enable row level security;
alter table public.study_settings enable row level security;
create policy "individual access" on public.study_items for all to authenticated
  using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
create policy "individual access" on public.study_logs for all to authenticated
  using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
create policy "individual access" on public.study_settings for all to authenticated
  using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
create index study_items_user on public.study_items (user_id);
