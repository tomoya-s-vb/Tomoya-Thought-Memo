-- 2026-12-23 本棚の上の段に出す「ピン留め」（読書中の本のうち、本人が選んだもの）。Supabase には migration「books_pins」として適用。
-- Notion には持たず、サイトの表示の好みとして Supabase に置く（端末をまたいで同じになるように）。
create table if not exists public.book_pins (
  page_id text primary key,
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  pinned_at timestamptz not null default now()
);
alter table public.book_pins enable row level security;
create policy "individual access" on public.book_pins for all to authenticated
  using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
