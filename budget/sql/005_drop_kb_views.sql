-- 新しい版（budget/）を main に入れたので、旧版のための一時的な kb_* ビューを消す。
-- Supabase には migration「drop_kb_compat_views」として適用済み。ここは記録用の写し。
drop view if exists public.kb_categories, public.kb_rules, public.kb_transactions, public.kb_settings, public.kb_imports, public.kb_settlements;
notify pgrst, 'reload schema';
