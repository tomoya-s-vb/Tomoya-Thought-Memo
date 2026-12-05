-- メモの提案機能用。CSV から取り込んだメモ空欄の明細は false で入り、
-- 「メモ確認」で承認・修正すると true になる。既存の明細は確認済み（true）。
-- Supabase には migration「kb_memo_checked」として適用済み。ここは記録用の写し。
alter table public.kb_transactions
  add column memo_checked boolean not null default true;
create index kb_transactions_memo_unchecked_idx on public.kb_transactions (user_id)
  where not memo_checked;
