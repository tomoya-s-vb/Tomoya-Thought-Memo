-- 家計簿アプリ（kakeibo/）用のテーブル。メモアプリのテーブルとは kb_ 接頭辞で分ける。
-- どのテーブルも RLS で「ログイン中の本人の行だけ」読み書きできる。
-- Supabase には migration「kb_schema」として適用済み。ここは記録用の写し。

create or replace function public.kb_touch_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

-- 取り込み履歴
create table public.kb_imports (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  kind text not null check (kind in ('mf_csv', 'sheet_xlsx')),
  filename text,
  stats jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

-- カテゴリ表（2026年の新体系）
create table public.kb_categories (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  kind text not null check (kind in ('income', 'expense')),
  major text not null,
  minor text not null,
  description text not null default '',
  summary_group text not null default '',
  sort_order integer not null default 0,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  unique (user_id, major, minor)
);

-- 立替精算のグループ
create table public.kb_settlements (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  title text not null,
  note text not null default '',
  closed boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- 明細
create table public.kb_transactions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  mf_id text not null,                 -- MF の ID。ID が無い行は 'local:' で始まる代わりの鍵
  source text not null check (source in ('mf_csv', 'sheet_import', 'manual')),
  import_id uuid references public.kb_imports(id) on delete set null,
  raw jsonb not null default '{}'::jsonb,   -- 取り込んだときの元の値
  date date not null,
  content text not null default '',
  amount bigint not null,
  account text not null default '',
  memo text not null default '',
  category_id uuid references public.kb_categories(id) on delete set null,
  status text not null default 'active' check (status in ('active', 'excluded')),
  exclude_reason text,
  edited_fields text[] not null default '{}',  -- 手で直した項目。再取り込みで上書きしない
  needs_review boolean not null default false,
  review_reason text,
  settlement_id uuid references public.kb_settlements(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, mf_id)
);
create index kb_transactions_user_date_idx on public.kb_transactions (user_id, date);
create index kb_transactions_category_idx on public.kb_transactions (category_id);
create index kb_transactions_settlement_idx on public.kb_transactions (settlement_id);
create index kb_transactions_import_idx on public.kb_transactions (import_id);

-- 自動ルール（取り込み時の判定・旧カテゴリの読み替え）
create table public.kb_rules (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  purpose text not null default 'migration' check (purpose in ('migration', 'import')),
  name text not null default '',
  priority integer not null default 100,
  enabled boolean not null default true,
  conditions jsonb not null default '{}'::jsonb,
  action jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index kb_rules_user_idx on public.kb_rules (user_id);

-- アプリの設定（まとめ表の照合用データなど）
create table public.kb_settings (
  user_id uuid primary key default auth.uid() references auth.users(id) on delete cascade,
  data jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

create trigger kb_transactions_touch before update on public.kb_transactions
  for each row execute function public.kb_touch_updated_at();
create trigger kb_settlements_touch before update on public.kb_settlements
  for each row execute function public.kb_touch_updated_at();
create trigger kb_settings_touch before update on public.kb_settings
  for each row execute function public.kb_touch_updated_at();

alter table public.kb_imports enable row level security;
alter table public.kb_categories enable row level security;
alter table public.kb_settlements enable row level security;
alter table public.kb_transactions enable row level security;
alter table public.kb_rules enable row level security;
alter table public.kb_settings enable row level security;

create policy "individual access" on public.kb_imports for all to authenticated
  using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
create policy "individual access" on public.kb_categories for all to authenticated
  using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
create policy "individual access" on public.kb_settlements for all to authenticated
  using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
create policy "individual access" on public.kb_transactions for all to authenticated
  using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
create policy "individual access" on public.kb_rules for all to authenticated
  using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
create policy "individual access" on public.kb_settings for all to authenticated
  using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
