/**
 * Tomoya Budget：au PAY の利用通知メールを家計簿に送る（Google Apps Script）
 *
 * 使い方（くわしくはアプリの「取り込み」→「au PAY（Gmail から自動）」）
 *   1. https://script.google.com で「新しいプロジェクト」を作り、このコードを全部貼り付けて保存する
 *   2. 上の関数の選択で「setup」を選んで「実行」する（初回だけ Gmail を読む許可を求められます）
 *   これで 5 分ごとに、新しい au PAY のメールを家計簿の受け口に送ります。
 *
 * 送るのはメールの件名・本文・受信日時だけです。読み取り（金額・お店・日付）とカテゴリ付けは
 * 家計簿アプリを開いたときにアプリ側で行います。同じメールは二重には入りません。
 * TOKEN は家計簿の受け口に入れるためだけの鍵です。人に見せないでください（漏れたらアプリで鍵を消せば無効になります）。
 */
const TOKEN = '__TOKEN__';
const ENDPOINT = 'https://itvumfppblhirvbuynwt.supabase.co/rest/v1/rpc/budget_inbox_push';
const API_KEY = 'sb_publishable_iOkh_MHaXukHHDHV8d8Shw__rwczL54';
// au PAY の利用通知メールを探す条件（Gmail の検索と同じ書き方）
const QUERY = '"au PAYのご利用内容をお知らせ"';

// 何分ごとに見るか（1・5・10・15・30 から選ぶ）。
// 1 分にもできるが、無料の Google アカウントは 1 日に動かせる時間（約 90 分）に上限があるので、5 分がおすすめ
const EVERY_MINUTES = 5;

/** 定期的に呼ばれる。直近 2 日分のメールを送る（送り済みのものは受け口側で読み飛ばす） */
function sendAuPayMails() {
  send_(QUERY + ' newer_than:2d', 100);
}

/** 最初に一度だけ実行する：定期的な自動実行を登録し、直近 60 日分をまとめて送る（間隔を変えたときも、もう一度実行する） */
function setup() {
  ScriptApp.getProjectTriggers()
    .filter(t => t.getHandlerFunction() === 'sendAuPayMails')
    .forEach(t => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('sendAuPayMails').timeBased().everyMinutes(EVERY_MINUTES).create();
  const n = send_(QUERY + ' newer_than:60d', 500);
  Logger.log('準備できました。' + n + ' 通のメールを送りました（家計簿アプリを開くと明細になります）。');
}

function send_(query, max) {
  const items = [];
  for (let start = 0; start < max; start += 50) {
    const threads = GmailApp.search(query, start, 50);
    for (const th of threads) {
      for (const m of th.getMessages()) {
        const body = m.getPlainBody() || '';
        if (body.indexOf('au PAY') < 0) continue;
        items.push({ id: m.getId(), received_at: m.getDate().toISOString(), subject: m.getSubject(), body: body.slice(0, 20000) });
      }
    }
    if (threads.length < 50) break;
  }
  for (let i = 0; i < items.length; i += 100) {
    const res = UrlFetchApp.fetch(ENDPOINT, {
      method: 'post',
      contentType: 'application/json',
      headers: { apikey: API_KEY },
      payload: JSON.stringify({ p_token: TOKEN, p_items: items.slice(i, i + 100) }),
      muteHttpExceptions: true,
    });
    if (res.getResponseCode() >= 300) {
      throw new Error('家計簿への送信に失敗しました（' + res.getResponseCode() + '）：' + res.getContentText());
    }
  }
  return items.length;
}
