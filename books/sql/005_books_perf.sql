-- 2026-12-23 軽くするための変更。Supabase には migration「books_perf_search」として適用済み。
-- 1) 検索用に、Notion のページ本文の文字を写しに持つ（body_text）。画面には読み込まず、検索のときだけサーバー側で探す。
-- 2) changed_at：表示に関わる列が変わったときだけ進む時刻。サイトは前回より新しい行だけを読み直す。
-- 3) 最初の取り込み（表紙335冊ほどの縮小と、検索用の本文）を15分ごとに少しずつ進める。
--    残りがなくなったら（または始めてから3日たったら）15分ごとの定時実行は自分で止まり、
--    あとは毎晩3:30の全件取り直し（books-nightly-sync）が新しく増えた表紙と本文を取り込む。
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

-- 15分ごとに呼ばれる。本がまだ写されていなければ何もしない（トークンを入れる前）。
create or replace function public.book_backlog_tick()
returns text language plpgsql security definer set search_path = '' as $$
declare
  n_items int; n_left int; started timestamptz;
begin
  select count(*) into n_items from public.book_items where not removed;
  if n_items = 0 then return 'waiting'; end if;
  select count(*) into n_left from public.book_items where not removed and (
    (coalesce(cover_src_key, '') <> coalesce(cover_key, '') and coalesce(cover_key, '') <> 'x:' || coalesce(cover_src_key, ''))
    or (notion_edited_at is not null and (body_synced_at is null or body_synced_at < notion_edited_at)));
  select value::timestamptz into started from public.book_config where key = 'backlog_started';
  if started is null then
    insert into public.book_config (key, value) values ('backlog_started', now()::text)
      on conflict (key) do update set value = excluded.value;
    started := now();
  end if;
  if n_left = 0 or now() - started > interval '3 days' then
    perform cron.unschedule('books-backlog');
    return 'done';
  end if;
  perform public.book_call_function('book-sync', '{"mode":"backlog"}'::jsonb);
  return 'called';
end $$;
revoke all on function public.book_backlog_tick() from public, anon, authenticated;

select cron.schedule('books-backlog', '*/15 * * * *', $$select public.book_backlog_tick()$$);
