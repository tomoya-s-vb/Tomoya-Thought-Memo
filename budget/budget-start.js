/* 起動。ほかの budget-*.js がそろってから動くよう、必ず最後に読み込む */
/* ── 起動 ── */
(async () => {
  const { data } = await sb.auth.getSession();
  if (data.session) enterApp(data.session.user);
})();
