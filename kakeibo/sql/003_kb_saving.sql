-- 貯蓄・投資（積立NISA）を支出から分けるため、カテゴリの種類に 'saving' を足す。
-- その他／投資信託 を、同じ id のまま 貯蓄・投資／積立NISA に置き換える（明細の付け替えは不要）。
-- Supabase には migration「kb_saving_category」として適用済み。ここは記録用の写し。
alter table public.kb_categories drop constraint kb_categories_kind_check;
alter table public.kb_categories add constraint kb_categories_kind_check check (kind in ('income', 'expense', 'saving'));
update public.kb_categories
   set kind = 'saving', major = '貯蓄・投資', minor = '積立NISA',
       description = 'NISA の積立。支出には含めない', summary_group = '貯蓄・投資', sort_order = 200
 where major = 'その他' and minor = '投資信託';
update public.kb_rules
   set action = jsonb_set(jsonb_set(action, '{major}', '"貯蓄・投資"'), '{minor}', '"積立NISA"')
 where action->>'type' = 'category' and action->>'major' = 'その他' and action->>'minor' = '投資信託';
