-- 2026-12-23 軽くするための変更。Supabase には migration「books_perf_search」として適用済み。
-- 1) 検索用に、Notion のページ本文の文字を写しに持つ（body_text）。画面には読み込まず、検索のときだけサーバー側で探す。
-- 2) changed_at：表示に関わる列が変わったときだけ進む時刻。サイトは前回より新しい行だけを読み直す。
-- 3) 表紙と本文の取り込みの続きを15分ごとに少しずつ進める（残りがなければすぐ終わる）。
alter table public.book_items
  add column if not exists body_text text,
  add column if not exists body_synced_at timestamptz,
  add column if not exists changed_at timestamptz not null default now();

create or replace function public.book_items_touch_changed()
returns trigger language plpgsql set search_path = '' as $$
begin
  if (to_jsonb(new) - array['synced_at','changed_at','body_text','body_synced_at','cover_src_url'])
     is distinct from (to_jsonb(old) - array['synced_at','changed_at','body_text','body_synced_at','cover_src_url']) then
    new.changed_at := now();
  else
    new.changed_at := old.changed_at;
  end if;
  return new;
end $$;

drop trigger if exists book_items_changed on public.book_items;
create trigger book_items_changed before update on public.book_items
  for each row execute function public.book_items_touch_changed();

create index if not exists book_items_user_changed on public.book_items (user_id, changed_at);

select cron.schedule('books-backlog', '*/15 * * * *',
  $$select public.book_call_function('book-sync', '{"mode":"backlog"}'::jsonb)$$);
