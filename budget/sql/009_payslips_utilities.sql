-- 本会計（明細）とは別に記録する、給与明細とインフラ（電気・ガス・水道）の使用量・料金。
-- Supabase には migration「budget_payslips_utilities」として適用済み。ここは記録用の写し。

-- 給与明細：1か月の給与・1回の賞与ごとに1行。項目は増減できるように [{name, amount}] の配列で持つ。
create table public.budget_payslips (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  pay_month date not null,                 -- 支給された月（その月の1日）
  kind text not null default 'salary' check (kind in ('salary', 'bonus')),
  earnings jsonb not null default '[]',    -- 支給 [{name, amount}]
  deductions jsonb not null default '[]',  -- 控除 [{name, amount}]
  memo text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, pay_month, kind)
);

-- インフラ：月ごと・種類ごとに1行（水道は2か月に1回なので、ない月は行がない）。
create table public.budget_utilities (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  month date not null,                     -- 対象の月（その月の1日）
  kind text not null check (kind in ('electricity', 'gas', 'water')),
  usage numeric,                           -- 使用量（電力 kWh・ガス m3・水道 m3）
  amount integer,                          -- 料金（円）
  note text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, kind, month)
);

alter table public.budget_payslips enable row level security;
alter table public.budget_utilities enable row level security;
create policy "individual access" on public.budget_payslips for all to authenticated
  using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
create policy "individual access" on public.budget_utilities for all to authenticated
  using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
