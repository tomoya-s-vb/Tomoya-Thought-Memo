-- Tomoya Books（本棚）のテーブル。メモ・家計簿・学習と同じ Supabase プロジェクトに置く。
-- Supabase には migration「books_schema」として適用済み。ここは記録用の写し。
--
-- 正本は Notion の Input List（インプットリスト）。ここにあるのは表示を速くするための写しで、
-- 写しを書けるのは Edge Function（service_role）だけ。ブラウザからは読むだけ。
-- 例外は読書メモ（book_notes）で、ブラウザが下書きを保存し、Edge Function が Notion の🌟内容メモに反映する。

-- 本1冊（Notion のページ1枚）につき1行。id は Notion のページid（ハイフンつき）。
create table public.book_items (
  id text primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  kind text,                               -- 種別（Book・Article・YouTube/Podcast・poem）
  title text not null default '',          -- Title
  authors text not null default '',        -- 著者・作者
  isbn text,                               -- ISBN（13桁、ハイフンなし）
  publisher text,                          -- 出版社
  published_year integer,                  -- 出版年
  url text,                                -- URL（Amazon に統一中）
  status text,                             -- ステータス
  status_group text,                       -- 未着手・読書中・読了（ステータスのグループ）
  source_ids text[] not null default '{}', -- 元ネタ（同じインプットリストのページid）
  tags text[] not null default '{}',       -- Tag
  budget_source text,                      -- 予算源
  storage_place text,                      -- 保管場所
  acquired_on date,                        -- 取得日付
  comment text not null default '',        -- 購入・保存の理由・一言感想
  needs_check boolean not null default false,       -- 要確認
  needs_check_reason text not null default '',      -- 要確認の理由
  cover_src_key text,                      -- Notion の表紙ファイルの目印（変わったら取り直す）
  cover_src_url text,                      -- Notion の表紙の一時URL（約1時間で切れる）
  cover_path text,                         -- Storage（book-covers）の置き場所
  cover_key text,                          -- Storage に置いた表紙がどの目印のものか
  notion_url text,
  notion_created_at timestamptz,
  notion_edited_at timestamptz,
  synced_at timestamptz not null default now(),
  removed boolean not null default false   -- Notion で削除された（本棚から隠す）
);
create index book_items_user on public.book_items (user_id);
create index book_items_user_kind on public.book_items (user_id, kind) where not removed;

-- 選択肢の一覧（種別・ステータス・出版社・予算源・保管場所・Tag）。Notion のスキーマから写す。
create table public.book_options (
  user_id uuid not null references auth.users(id) on delete cascade,
  prop text not null,                      -- kind / status / publisher / budget_source / storage_place / tags
  name text not null,
  color text,
  grp text,                                -- ステータスだけ：未着手・読書中・読了
  sort integer not null default 0,
  primary key (user_id, prop, name)
);

-- 同期の様子（最後に取り直した時刻など）と、Notion の Webhook の検証用の値。
create table public.book_sync_state (
  user_id uuid primary key references auth.users(id) on delete cascade,
  last_full_at timestamptz,
  last_delta_at timestamptz,
  last_result jsonb not null default '{}',
  webhook_verification_token text,         -- Notion から届いた検証用の値（設定画面に出して Notion に貼る）
  webhook_token_at timestamptz,
  webhook_last_event_at timestamptz,
  updated_at timestamptz not null default now()
);

-- 読書メモ。本のページid ごとに1行。ブラウザが本文を保存し、book-notes-push が Notion に反映する。
create table public.book_notes (
  page_id text primary key,
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  body text not null default '',
  updated_at timestamptz not null default now(),  -- 本文を最後に保存した時刻（トリガーで入れる）
  pushed_at timestamptz,                   -- 最後に Notion の🌟内容メモへ反映した時刻
  pushed_body text,                        -- そのとき反映した本文
  notion_hash text,                        -- 反映直後（または取り込んだとき）の Notion 側の内容の照合用の値
  conflict boolean not null default false, -- Notion 側が直されていて反映を止めた
  conflict_at timestamptz,
  created_at timestamptz not null default now()
);
create index book_notes_user on public.book_notes (user_id);

create or replace function public.book_notes_touch() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.body is distinct from old.body then new.updated_at := now(); end if;
  return new;
end $$;
create trigger book_notes_touch before update on public.book_notes
  for each row execute function public.book_notes_touch();

-- Edge Function だけが読む設定（持ち主のユーザーid、定時実行の合言葉）。ブラウザからは読めない。
create table public.book_config (
  key text primary key,
  value text not null
);

alter table public.book_items enable row level security;
alter table public.book_options enable row level security;
alter table public.book_sync_state enable row level security;
alter table public.book_notes enable row level security;
alter table public.book_config enable row level security;   -- ポリシーなし＝ブラウザからは一切読めない

-- 写しは本人が読むだけ（書けるのは service_role の Edge Function）
create policy "owner read" on public.book_items for select to authenticated
  using ((select auth.uid()) = user_id);
create policy "owner read" on public.book_options for select to authenticated
  using ((select auth.uid()) = user_id);
create policy "owner read" on public.book_sync_state for select to authenticated
  using ((select auth.uid()) = user_id);
-- 読書メモは本人が読み書きできる
create policy "individual access" on public.book_notes for all to authenticated
  using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);

-- 持ち主（このプロジェクトのただ1人のユーザー）と、定時実行の合言葉
insert into public.book_config (key, value)
  select 'owner_id', id::text from auth.users order by created_at limit 1;
insert into public.book_config (key, value)
  values ('cron_secret', encode(extensions.gen_random_bytes(24), 'hex'));

-- 表紙の置き場所。非公開で、<ユーザーid>/<ページid>.<拡張子> に置き、本人だけが読める。
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
  values ('book-covers', 'book-covers', false, 5242880, array['image/jpeg','image/png','image/webp','image/gif']);
create policy "book covers owner read" on storage.objects for select to authenticated
  using (bucket_id = 'book-covers' and (storage.foldername(name))[1] = (select auth.uid())::text);
