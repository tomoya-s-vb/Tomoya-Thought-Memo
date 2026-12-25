-- 表示を速くするための変更（2026-12-25 適用）
alter policy "individual access" on public.notes using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
alter policy "individual access" on public.trash using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
alter policy "individual access" on public.folders using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
alter policy "individual access" on public.user_settings using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
create index if not exists notes_folder_id_idx on public.notes (folder_id);
create index if not exists notes_user_id_idx on public.notes (user_id);
create index if not exists trash_user_id_idx on public.trash (user_id);
create index if not exists folders_user_id_idx on public.folders (user_id);
