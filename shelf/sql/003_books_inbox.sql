-- Tomoya Books の「登録待ち」の箱。Supabase には migration「books_inbox」として適用済み。ここは記録用の写し。
--
-- Supabase のサーバーからは Amazon のページが読めないため、Amazon のリンク（amzn.asia の短縮リンクも）からの追加は
-- いったんこの箱に入れ、毎朝の定期処理（日記の取り込みと同じ）が Amazon を開いて Notion に Book のページを作る。
--   サイト：リンクを貼る → 書誌の下見（openBD など、任意）→ ステータスなどを選んで「登録待ちに入れる」で1行増える
--   定期処理：status = 'pending' の行を読み、Notion にページを作ったら status = 'done'、notion_page_id、processed_at を入れ、
--            book-sync の mode 'page' を呼んで写しと表紙を取り込む。作れなかったら status = 'failed' と error。

create table public.book_inbox (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  input text not null,                     -- 貼ったままの文字（リンクか ISBN）
  url text,                                -- 整えたリンク（https://www.amazon.co.jp/dp/ASIN の形。短縮リンクのままのこともある）
  isbn text,                               -- 下見で分かった ISBN-13（分からなければ空）
  title_hint text,                         -- 下見で分かった書名（本棚の「登録待ち」に出す）
  authors_hint text,
  preset jsonb not null default '{}',      -- 登録時に入れてほしい値：kind, status, storage_place, budget_source, acquired_on, tags, comment
  status text not null default 'pending' check (status in ('pending', 'done', 'failed')),
  error text,                              -- failed のときの理由
  notion_page_id text,                     -- 作った Notion のページid
  created_at timestamptz not null default now(),
  processed_at timestamptz
);
create index book_inbox_user_status on public.book_inbox (user_id, status);
alter table public.book_inbox enable row level security;
create policy "individual access" on public.book_inbox for all to authenticated
  using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
