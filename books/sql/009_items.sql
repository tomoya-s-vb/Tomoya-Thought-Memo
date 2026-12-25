-- 持ち物（欲しい・持っている・手放した）のためのテーブルと定時実行。正本は Notion の「現在の所有物一覧」。
-- Supabase には migration「items」として適用する（記録用の写し）。
--
-- 流れ：
--   アプリの「追加」に商品のリンクを貼る（または手で入れる）→ item-sync の mode 'create' がその場で所有物一覧にページを作る
--     作ったページは shelf_inbox にも1行残す（kind = 'item'、status = 'done'、notion_page_id、filled_at は空）
--   → 毎朝の取り込み（このチャンネルの定期処理）が、filled_at が空の行のページを開き、
--     項目名・価格のうち空のものと、本文が空なら商品の画像をリンク先から読んで埋め、filled_at を入れる。
--   Notion につながらないとき（連携に所有物一覧をつなぐ前など）は、shelf_inbox に status = 'pending' で入れ、
--     毎朝の取り込みがページを作って埋める。
--
-- 写し（belonging_items）は 189件すべてを持つ（一覧での確かめ・絞り込みに使う項目はすべて写す）。
-- 状態が空のページは「持っている」として扱う（status は Notion の値そのまま、空なら null）。
-- 写真は本文の最初の画像を縮小して book-covers バケットの <ユーザーid>/items/<ページid>.jpg に置く。

alter table public.shelf_inbox drop constraint if exists shelf_inbox_kind_check;
alter table public.shelf_inbox add constraint shelf_inbox_kind_check check (kind in ('shop', 'item'));

create table public.belonging_items (
  id text primary key,                     -- Notion のページid（ハイフンつき）
  user_id uuid not null references auth.users(id) on delete cascade,
  name text not null default '',           -- 項目
  status text,                             -- 状態（欲しい・持っている・手放した。空なら持っている）
  tags text[] not null default '{}',       -- タグ
  place text,                              -- 保管場所
  price integer,                           -- 価格
  acquired_on date,                        -- 入手時期
  deadline date,                           -- 期限
  url text,                                -- URL
  note text not null default '',           -- 入手経路・経緯・特徴など
  photo_src_key text,                      -- 本文の最初の画像（ブロックid＋更新日時）。空なら画像なし
  photo_key text,                          -- Storage に置いた画像の元（photo_src_key と同じなら最新。x: で始まれば取れなかった）
  photo_path text,                         -- Storage のパス
  photo_checked_at timestamptz,            -- 本文を読んで画像を確かめた時刻
  notion_url text,
  notion_created_at timestamptz,
  notion_edited_at timestamptz,
  synced_at timestamptz not null default now(),
  removed boolean not null default false   -- Notion で削除された
);
create index belonging_items_user on public.belonging_items (user_id) where not removed;
alter table public.belonging_items enable row level security;
create policy "read own" on public.belonging_items for select to authenticated
  using ((select auth.uid()) = user_id);

-- 毎日 4:10（日本時間）に、Notion で変わった持ち物を取り直し、写真の変わったものを縮小して置く
select cron.schedule('items-nightly-sync', '10 19 * * *', $$select public.book_call_function('item-sync', '{"mode":"delta","photos":true}'::jsonb)$$);
