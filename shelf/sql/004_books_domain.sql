-- 2026-12-23 の Notion インプットリストの変更に合わせた列。Supabase には migration「books_domain_referrer_finished」として適用済み。
--   Tag_Domain（1冊に1つの大分類。別データベース「Tag_Domain」のページを指すリレーション）→ domain_ids
--   紹介元（要約動画などで知った場合のチャンネル。セレクト）→ referrer
--   読了日（日付。ステータスが読了のグループに移ったとき、サイトと同期処理が自動で入れる）→ finished_on
-- 大分類の名前は book_options に prop = 'domain'、ref_id = Tag_Domain のページid で写す。
alter table public.book_items
  add column if not exists domain_ids text[] not null default '{}',
  add column if not exists referrer text,
  add column if not exists finished_on date;
alter table public.book_options add column if not exists ref_id text;
