-- Tomoya Memo（memo/）用のテーブル・権限・添付ファイル置き場。
-- 家計簿（budget/sql/）・学習（study/sql/）と同じ Supabase プロジェクトに置いている。
-- メモのテーブルは Supabase の画面で直接作ったため migration の記録がない。
-- ここは 2026-12-14 時点の実際の設定を読み取って書き起こした記録用の写し。
-- 新しいプロジェクトに作り直すときは、このファイルを SQL Editor で1回流す。

-- フォルダ（「📝To Notion」など）
create table public.folders (
  id uuid primary key default gen_random_uuid(),
  user_id uuid default auth.uid() references auth.users(id),
  name text not null,
  sort_order double precision default 0,
  created_at timestamptz default now()
);

-- メモ本体。theme はタグ、attachments は添付ファイルの情報（実体は Storage の attachments）。
-- last_writer_session は複数の端末で同時に編集したときに、どの端末の保存かを見分けるためのもの。
create table public.notes (
  id uuid primary key default gen_random_uuid(),
  user_id uuid default auth.uid() references auth.users(id),
  title text,
  content text,
  theme text[] default '{}'::text[],
  sort_order double precision,
  updated_at timestamptz default now(),
  pinned boolean default false,
  folder_id uuid references public.folders(id) on delete set null,
  attachments jsonb not null default '[]'::jsonb,
  last_writer_session text
);

-- ゴミ箱。消したメモの写しを残す。
create table public.trash (
  id uuid primary key default gen_random_uuid(),
  user_id uuid default auth.uid() references auth.users(id),
  title text,
  content text,
  deleted_at timestamptz default now(),
  original_id uuid
);

-- 並び順などの設定（1人1行）
create table public.user_settings (
  user_id uuid primary key default auth.uid() references auth.users(id),
  note_sort_mode text default 'manual',
  tag_sort_mode text default 'alpha',
  tag_order jsonb default '[]'::jsonb,
  updated_at timestamptz default now()
);

-- どのテーブルも「ログイン中の本人の行だけ」読み書きできる。
alter table public.folders enable row level security;
alter table public.notes enable row level security;
alter table public.trash enable row level security;
alter table public.user_settings enable row level security;

create policy "individual access" on public.folders
  for all using (auth.uid() = user_id) with check (auth.uid() = user_id);
create policy "individual access" on public.notes
  for all using (auth.uid() = user_id) with check (auth.uid() = user_id);
create policy "individual access" on public.trash
  for all using (auth.uid() = user_id) with check (auth.uid() = user_id);
create policy "individual access" on public.user_settings
  for all using (auth.uid() = user_id) with check (auth.uid() = user_id);

-- 30日より前にゴミ箱へ入れたものを消す関数。
-- 2026-12-14 時点では、アプリからも定期実行からも呼ばれていなかった。毎日の自動実行は 002_trash_auto_cleanup.sql で設定する。
create or replace function public.delete_old_trash()
returns void
language sql
as $$
  delete from trash where deleted_at < now() - interval '30 days';
$$;

-- 別の端末で編集した内容をすぐ反映するため、Realtime で変更を配信する。
alter publication supabase_realtime add table public.notes, public.folders, public.user_settings;

-- 添付ファイル置き場（非公開）。各自のフォルダ（ユーザーIDの名前）の中だけ読み書きできる。
insert into storage.buckets (id, name, public) values ('attachments', 'attachments', false);

create policy "attachments: select own files" on storage.objects
  for select using (bucket_id = 'attachments' and (storage.foldername(name))[1] = auth.uid()::text);
create policy "attachments: insert own files" on storage.objects
  for insert with check (bucket_id = 'attachments' and (storage.foldername(name))[1] = auth.uid()::text);
create policy "attachments: delete own files" on storage.objects
  for delete using (bucket_id = 'attachments' and (storage.foldername(name))[1] = auth.uid()::text);
