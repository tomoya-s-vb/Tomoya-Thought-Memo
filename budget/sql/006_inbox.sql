-- 自動取得の受け口（au PAY の利用通知メールなど）。
-- Gmail 側の小さなスクリプト（Google Apps Script）が、メール本文をそのまま budget_inbox に送る。
-- スクリプトはログイン情報を持たず、アプリで作った「連携用の鍵」だけを持つ。鍵はハッシュだけを保存し、
-- 鍵でできるのは budget_inbox_push を呼んで受け口に入れることだけ（明細の読み書きはできない）。
-- 受け口の中身は、アプリを開いたときに明細へ取り込む（解析・カテゴリ付けはアプリ側）。
-- Supabase には migration「budget_inbox」として適用済み。ここは記録用の写し。

alter table public.budget_transactions drop constraint budget_transactions_source_check;
alter table public.budget_transactions add constraint budget_transactions_source_check
  check (source in ('mf_csv', 'sheet_import', 'manual', 'aupay_mail', 'bank_csv'));
alter table public.budget_imports drop constraint budget_imports_kind_check;
alter table public.budget_imports add constraint budget_imports_kind_check
  check (kind in ('mf_csv', 'sheet_xlsx', 'aupay_mail', 'bank_csv'));

create table public.budget_ingest_tokens (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  label text not null default '',
  token_hash text not null unique,      -- sha256(鍵) の16進
  created_at timestamptz not null default now(),
  last_used_at timestamptz
);
create index budget_ingest_tokens_user_idx on public.budget_ingest_tokens (user_id);

create table public.budget_inbox (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  source text not null check (source in ('aupay_mail')),
  ext_id text not null,                 -- Gmail のメッセージ ID（二重に入らないように）
  received_at timestamptz,
  subject text not null default '',
  body text not null default '',
  processed_at timestamptz,             -- 明細に取り込んだ（または取り込めないと判断した）とき
  result text,                          -- 取り込んだ結果のメモ（「支払として取り込み」「対象外のメール」など）
  created_at timestamptz not null default now(),
  unique (user_id, source, ext_id)
);
create index budget_inbox_user_pending_idx on public.budget_inbox (user_id) where processed_at is null;

alter table public.budget_ingest_tokens enable row level security;
alter table public.budget_inbox enable row level security;
create policy "individual access" on public.budget_ingest_tokens for all to authenticated
  using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
create policy "individual access" on public.budget_inbox for all to authenticated
  using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);

-- 鍵を確かめて、受け口に入れる。入った件数を返す（同じメールは二重に入らない）。
create or replace function public.budget_inbox_push(p_token text, p_items jsonb)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid;
  v_n integer;
begin
  if p_token is null or length(p_token) < 32 then raise exception 'invalid token'; end if;
  select user_id into v_user from public.budget_ingest_tokens
    where token_hash = encode(pg_catalog.sha256(convert_to(p_token, 'UTF8')), 'hex');
  if v_user is null then raise exception 'invalid token'; end if;
  if jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) > 100 then raise exception 'bad items'; end if;
  update public.budget_ingest_tokens set last_used_at = now()
    where token_hash = encode(pg_catalog.sha256(convert_to(p_token, 'UTF8')), 'hex');
  insert into public.budget_inbox (user_id, source, ext_id, received_at, subject, body)
    select v_user, 'aupay_mail', left(i->>'id', 200), (i->>'received_at')::timestamptz,
           left(coalesce(i->>'subject', ''), 500), left(coalesce(i->>'body', ''), 20000)
    from jsonb_array_elements(p_items) as i
    where coalesce(i->>'id', '') <> ''
  on conflict (user_id, source, ext_id) do nothing;
  get diagnostics v_n = row_count;
  return v_n;
end;
$$;
revoke all on function public.budget_inbox_push(text, jsonb) from public;
-- 呼ぶのは Gmail のスクリプト（ログインなし）だけなので anon にだけ許す（migration budget_inbox_push_anon_only）。
-- SECURITY DEFINER を anon が呼べるという警告は出るが、正しい鍵がなければ何もできないので意図どおり。
grant execute on function public.budget_inbox_push(text, jsonb) to anon;
