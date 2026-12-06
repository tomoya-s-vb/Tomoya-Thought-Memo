-- 手持ち金額（口座ごとの残高）を追うための列。
-- チャージ・ATM 引き出し・口座間の振替のとき、お金が移った先の口座名を入れる。
-- 残高の計算では、この明細の口座から出て、移し先の口座に入ったものとして数える。
-- Supabase には migration「budget_transfer_account」として適用済み。ここは記録用の写し。
alter table public.budget_transactions
  add column transfer_account text;
