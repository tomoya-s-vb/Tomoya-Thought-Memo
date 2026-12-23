-- ゴミ箱の自動削除（2026-12-22 追加、同日 Supabase に適用済み。ジョブ名 memo-delete-old-trash）
-- 001 で作った delete_old_trash() は、アプリからも定期実行からも呼ばれていなかった。
-- そのため「30日後に自動的に完全削除されます」という表示どおりには消えず、ゴミ箱にたまり続けていた。
-- ここで pg_cron を有効にして、毎日 4:00（日本時間）にサーバー側で実行する。アプリを開かなくても動く。
-- 30日の数え方は、ゴミ箱に入れた日時（trash.deleted_at）から。

-- 関数を、どの権限から呼ばれても public.trash を指すように書き直す（中身は同じ）。
create or replace function public.delete_old_trash()
returns void
language sql
set search_path = ''
as $$
  delete from public.trash where deleted_at < now() - interval '30 days';
$$;

-- アプリ（ログイン中のユーザー）からは呼べないようにする。定期実行だけが使う。
revoke execute on function public.delete_old_trash() from public, anon, authenticated;

-- 定期実行の仕組み（Supabase の Database > Integrations > Cron と同じもの）
create extension if not exists pg_cron with schema pg_catalog;
grant usage on schema cron to postgres;

-- 毎日 19:00 UTC ＝ 4:00 JST。同じ名前のジョブがあれば上書きされる。
select cron.schedule('memo-delete-old-trash', '0 19 * * *', $$select public.delete_old_trash()$$);

-- 止めたいとき:
--   select cron.unschedule('memo-delete-old-trash');
-- 動いたかの確認:
--   select * from cron.job_run_details where jobid = (select jobid from cron.job where jobname = 'memo-delete-old-trash') order by start_time desc limit 5;
