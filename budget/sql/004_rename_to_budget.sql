-- アプリ名を「Tomoya Budget」に変えたので、テーブルなどの接頭辞を kb_ から budget_ に変える。
-- 中身（行・id・RLS のポリシー）はそのまま。名前だけを付け替える。
-- 旧版のページ（kakeibo/）が main から消えるまでのあいだは、kb_* の名前のビューで旧版も動くようにしておき、
-- 新しい版を main に入れたら 005 でビューを消す。
-- Supabase には migration「rename_kb_to_budget」として適用済み。ここは記録用の写し。
do $$
declare r record;
begin
  for r in select tablename from pg_tables where schemaname = 'public' and tablename like 'kb\_%' loop
    execute format('alter table public.%I rename to %I', r.tablename, 'budget_' || substr(r.tablename, 4));
  end loop;
  for r in select conrelid::regclass as tbl, conname from pg_constraint
           where connamespace = 'public'::regnamespace and conname like 'kb\_%' loop
    execute format('alter table %s rename constraint %I to %I', r.tbl, r.conname, 'budget_' || substr(r.conname, 4));
  end loop;
  for r in select indexname from pg_indexes where schemaname = 'public' and indexname like 'kb\_%' loop
    execute format('alter index public.%I rename to %I', r.indexname, 'budget_' || substr(r.indexname, 4));
  end loop;
  for r in select tgrelid::regclass as tbl, tgname from pg_trigger where tgname like 'kb\_%' loop
    execute format('alter trigger %I on %s rename to %I', r.tgname, r.tbl, 'budget_' || substr(r.tgname, 4));
  end loop;
end $$;
alter function public.kb_touch_updated_at() rename to budget_touch_updated_at;

-- 旧版のための一時的なビュー（RLS は元のテーブルのものが効くよう security_invoker）
create view public.kb_categories with (security_invoker = true) as select * from public.budget_categories;
create view public.kb_rules with (security_invoker = true) as select * from public.budget_rules;
create view public.kb_transactions with (security_invoker = true) as select * from public.budget_transactions;
create view public.kb_settings with (security_invoker = true) as select * from public.budget_settings;
create view public.kb_imports with (security_invoker = true) as select * from public.budget_imports;
create view public.kb_settlements with (security_invoker = true) as select * from public.budget_settlements;
grant select, insert, update, delete on public.kb_categories, public.kb_rules, public.kb_transactions,
  public.kb_settings, public.kb_imports, public.kb_settlements to authenticated;
notify pgrst, 'reload schema';
