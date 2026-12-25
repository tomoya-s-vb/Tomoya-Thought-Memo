-- 表示を速くするための変更（2026-12-25 適用）
create index if not exists book_pins_user_id_idx on public.book_pins (user_id);
