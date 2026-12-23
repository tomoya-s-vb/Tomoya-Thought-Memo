-- Tomoya Books の定時実行（毎晩の全件取り直しと、読書メモのまとめての反映）。
-- Supabase には migration「books_cron」として適用済み。ここは記録用の写し。
-- pg_cron から pg_net で Edge Function を呼ぶ。合言葉（book_config の cron_secret）を x-book-cron ヘッダーで送る。

create extension if not exists pg_net with schema extensions;

create or replace function public.book_call_function(fn text, body jsonb)
returns bigint
language sql
security definer
set search_path = ''
as $$
  select net.http_post(
    url := 'https://itvumfppblhirvbuynwt.supabase.co/functions/v1/' || fn,
    headers := jsonb_build_object(
      'content-type', 'application/json',
      'x-book-cron', (select value from public.book_config where key = 'cron_secret')
    ),
    body := body,
    timeout_milliseconds := 150000
  );
$$;
revoke all on function public.book_call_function(text, jsonb) from public, anon, authenticated;

-- 毎日 3:30（日本時間）に全件取り直し、3:45 に反映していない読書メモを Notion へ
select cron.schedule('books-nightly-sync', '30 18 * * *', $$select public.book_call_function('book-sync', '{"mode":"full"}'::jsonb)$$);
select cron.schedule('books-nightly-notes', '45 18 * * *', $$select public.book_call_function('book-notes-push', '{"mode":"pending"}'::jsonb)$$);
