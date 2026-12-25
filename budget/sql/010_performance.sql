-- 表示を速くするための変更（2026-12-25 適用）
create index if not exists budget_imports_user_id_idx on public.budget_imports (user_id);
create index if not exists budget_settlements_user_id_idx on public.budget_settlements (user_id);
