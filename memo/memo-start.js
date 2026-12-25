/* 起動。ほかの memo-*.js がそろってから動くよう、必ず最後に読み込む */
/* Keep the realtime connection authenticated across token refreshes */
sb.auth.onAuthStateChange((event, session) => {
  if (event === 'PASSWORD_RECOVERY') { showRecoveryScreen(); return; }
  if (session) {
    uid = session.user.id;
    sb.realtime.setAuth(session.access_token);
  }
});

(async function initAuth() {
  if (inRecoveryFlow) return; // wait for the PASSWORD_RECOVERY event / the form above instead
  const { data: { session } } = await sb.auth.getSession();
  if (session) {
    uid = session.user.id;
    await sb.realtime.setAuth(session.access_token);
    enterApp();
  }
})();
