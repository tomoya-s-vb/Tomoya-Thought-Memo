-- 本の性質（Notion の select「本の性質」：一般書・専門書・文芸・エッセイ・体験記）を写しに持つ
alter table public.book_items add column if not exists nature text;
