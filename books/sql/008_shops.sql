-- お店（行きたい店）のためのテーブルと定時実行。正本は Notion の「Eat Out & Space Log」。
-- Supabase には migration「shops」として適用する（記録用の写し）。
--
-- 流れ：
--   アプリの「追加」に食べログのリンクを貼る → shelf_inbox に1行（kind = 'shop'、status = 'pending'）
--   → 毎日の取り込み（メインチャンネルの定期処理）が食べログを開いて Eat Out に「状態：行きたい」のページを作り、
--     status = 'done'、notion_page_id、processed_at を入れ、shop-sync の mode 'page' を呼んで写しに入れる。
--   Supabase のサーバーからは食べログのページが読めない（403）ため、読み取りは定期処理が受け持つ。
--
-- shelf_inbox は、本以外（お店、のちに映画・欲しいものなど）の共通の受け箱。本はこれまでどおり book_inbox を使う。

create table public.shelf_inbox (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  kind text not null check (kind in ('shop')),
  input text not null,                     -- 貼ったままの文字（共有メニューの文やリンク）
  url text,                                -- 整えたリンク（食べログは https://tabelog.com/<県>/<A..>/<A..>/<番号>/）
  title_hint text,                         -- 貼った文から分かった店名（なければ空）
  preset jsonb not null default '{}',      -- 登録時に入れてほしい値：reason（きっかけ）など
  status text not null default 'pending' check (status in ('pending', 'done', 'failed')),
  error text,
  notion_page_id text,
  created_at timestamptz not null default now(),
  processed_at timestamptz
);
create index shelf_inbox_user_status on public.shelf_inbox (user_id, kind, status);
alter table public.shelf_inbox enable row level security;
create policy "individual access" on public.shelf_inbox for all to authenticated
  using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);

-- 行きたい店の写し（Eat Out のうち「状態：行きたい」のページ）。書くのは shop-sync（service_role）だけ。
create table public.shop_items (
  id text primary key,                     -- Notion のページid（ハイフンつき）
  user_id uuid not null references auth.users(id) on delete cascade,
  name text not null default '',           -- 店名
  url text,                                -- URL（食べログ）
  status text,                             -- 状態（行きたい・行った）
  genres text[] not null default '{}',     -- ジャンル
  station text,                            -- 最寄り駅
  place text not null default '',          -- 場所（自分のメモ）
  address text not null default '',        -- 住所
  budget text not null default '',         -- 予算
  rating numeric,                          -- 食べログ評価
  hours text not null default '',          -- 営業時間（定休日も）
  reason text not null default '',         -- きっかけ
  visited_on date,                         -- 日付（行った日）
  notion_url text,
  notion_created_at timestamptz,
  notion_edited_at timestamptz,
  synced_at timestamptz not null default now(),
  removed boolean not null default false   -- 行った・削除などで「行きたい」から外れた
);
create index shop_items_user on public.shop_items (user_id) where not removed;
alter table public.shop_items enable row level security;
create policy "read own" on public.shop_items for select to authenticated
  using ((select auth.uid()) = user_id);

-- 毎日 3:50（日本時間）に「行きたい」の店を取り直す（件数が少ないので軽い）
select cron.schedule('shops-nightly-sync', '50 18 * * *', $$select public.book_call_function('shop-sync', '{"mode":"wish"}'::jsonb)$$);
