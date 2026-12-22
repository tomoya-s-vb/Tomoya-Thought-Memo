# Tomoya Thought Memo

智也が自分用に作っている3つのウェブアプリです。GitHub Pages で公開しています。
スマホのホーム画面に追加して使う前提で、それぞれ「本体」と「クイック入力」の2ページがあります。

| アプリ | 内容 | 本体 | クイック入力 |
| --- | --- | --- | --- |
| Tomoya Memo（memo/） | メモ。フォルダ・タグ・添付・ゴミ箱。日記の下書きもここに書く | [memo/](https://tomoya-s-vb.github.io/Tomoya-Thought-Memo/memo/) | [memo/quick.html](https://tomoya-s-vb.github.io/Tomoya-Thought-Memo/memo/quick.html) |
| Tomoya Budget（budget/） | 家計簿。明細の取り込み・分類・集計・グラフ、給与明細とインフラ | [budget/](https://tomoya-s-vb.github.io/Tomoya-Thought-Memo/budget/) | [budget/quick.html](https://tomoya-s-vb.github.io/Tomoya-Thought-Memo/budget/quick.html) |
| Tomoya Study（study/） | 毎日の学習の記録 | [study/](https://tomoya-s-vb.github.io/Tomoya-Thought-Memo/study/) | [study/quick.html](https://tomoya-s-vb.github.io/Tomoya-Thought-Memo/study/quick.html) |

いちばん上の `index.html` と `quick.html` は、前の URL（memo がいちばん上にあったころ）から来た人を `memo/` に移すためだけのページです。

## フォルダの中身

```
index.html, quick.html   前の URL から memo/ へ移すページ
memo/
  index.html             本体（HTML・CSS・JS がこの1ファイルに入っている）
  quick.html             クイックメモ
  manifest.json, icon-*  ホーム画面用のアイコンと設定
  sql/                   データベースの設定（記録用の写し）
budget/
  index.html             本体の画面
  budget-core.js         読み込み・分類・集計の処理
  budget-records.js      明細の一覧と編集
  budget-charts.js       グラフ
  quick.html             クイック入力
  manifest*.json, icon-* ホーム画面用のアイコンと設定
  sql/                   データベースの設定（001〜009、記録用の写し）
  gas/aupay-mail.gs      au PAY の利用通知メールを家計簿に送る Google Apps Script
study/
  index.html             本体
  quick.html             クイック報告
  study-core.js          本体とクイック報告で共通の処理
  manifest*.json, icon-* ホーム画面用のアイコンと設定
  sql/                   データベースの設定（記録用の写し）
```

ビルドの手順はありません。素の HTML と JavaScript だけで動きます。Supabase のライブラリは CDN（jsDelivr）から読み込んでいます。

## データの置き場所

- 3つのアプリとも、同じ Supabase プロジェクト「Tomoya Thought Memo」にデータを置いています。
- ログインはメールとパスワード（Supabase Auth）です。
- テーブルはアプリごとに分かれています。
  - メモ: `notes`, `folders`, `trash`, `user_settings`、添付ファイルは Storage の `attachments`
  - 家計簿: `budget_` で始まるテーブル
  - 学習: `study_` で始まるテーブル
- どのテーブルも RLS（行ごとの権限）で「ログイン中の本人の行だけ」読み書きできるようにしています。
- ページに書いてあるのは公開用の鍵（publishable key）だけです。管理用の鍵（service_role など）はリポジトリに入れないでください。
- 端末の中（localStorage）には、表示の設定や書きかけの下書きだけを置いています。

## データベースを作り直すとき

`*/sql/` の SQL は、いまの Supabase の設定を書き写した記録です。新しいプロジェクトに作り直すときは、Supabase の SQL Editor で次の順に流します。

1. `memo/sql/001_memo_schema.sql`、`memo/sql/002_trash_auto_cleanup.sql`（ゴミ箱の30日自動削除）
2. `budget/sql/001_kb_schema.sql` から `009_payslips_utilities.sql` まで番号順（`007_reclassify_2026-12-05.sql` は既存データの修正なので、空のプロジェクトでは飛ばす）
3. `study/sql/001_study_schema.sql`

そのあと、各ページの中の Supabase の URL と公開用の鍵を、新しいプロジェクトのものに書き換えます。

テーブルの形を変えたときは、同じアプリの `sql/` に次の番号のファイルを足して、変更を記録してください。
