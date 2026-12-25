# Tomoya Thought Memo

智也が自分用に作っている4つのウェブアプリです。GitHub Pages で公開しています。
スマホのホーム画面に追加して使う前提です。メモと学習は「本体」と「クイック入力」を別々のアイコンにできます。家計簿のクイック入力は本体と同じアプリの1画面で、本の追加は本体の「追加」タブです。

| アプリ | 内容 | 本体 | クイック入力 |
| --- | --- | --- | --- |
| Tomoya Memo（memo/） | メモ。フォルダ・タグ・添付・ゴミ箱。日記の下書きもここに書く | [memo/](https://tomoya-s-vb.github.io/Tomoya-Thought-Memo/memo/) | [memo/quick.html](https://tomoya-s-vb.github.io/Tomoya-Thought-Memo/memo/quick.html) |
| Tomoya Budget（budget/） | 家計簿。明細の取り込み・分類・集計・グラフ、給与明細とインフラ | [budget/](https://tomoya-s-vb.github.io/Tomoya-Thought-Memo/budget/) | [budget/quick.html](https://tomoya-s-vb.github.io/Tomoya-Thought-Memo/budget/quick.html)（本体の左上「＋ クイック入力」から開く） |
| Tomoya Study（study/） | 毎日の学習の記録 | [study/](https://tomoya-s-vb.github.io/Tomoya-Thought-Memo/study/) | [study/quick.html](https://tomoya-s-vb.github.io/Tomoya-Thought-Memo/study/quick.html) |
| Tomoya Shelf（shelf/） | 本棚。Notion のインプットリストを表紙で並べる。お店・映画・持ち物のタブもある。追加・編集・読書メモ・集計（前の books/ を開いても shelf/ に移る） | [shelf/](https://tomoya-s-vb.github.io/Tomoya-Thought-Memo/shelf/) | 本体の「追加」タブ（Amazon のリンクか ISBN を貼る） |

いちばん上の `index.html` と `quick.html` は、前の URL（memo がいちばん上にあったころ）から来た人を `memo/` に移すためだけのページです。

## フォルダの中身

```
index.html, quick.html   前の URL から memo/ へ移すページ
common/
  theme.css              全ページ共通の色・文字・ログイン画面
  app.js                 全ページ共通の接続先・公開用の鍵・ログイン・小さな道具
memo/
  index.html             本体の画面の部品（HTML）
  memo.css               見た目
  memo-app.js            状態・ログイン・書き出し
  memo-ai.js             AI（整理・記事化・質問）と複製
  memo-sync.js           読み込み・同期・オフラインの下書き・設定
  memo-list.js           タグ・フォルダ・一覧
  memo-editor.js         メモを開く・編集画面・リンク表示
  memo-tools.js          時計・ストップウォッチ・タグの選択
  memo-actions.js        テンプレート・保存・削除・キー操作
  memo-start.js          起動（必ず最後に読み込む）
  quick.html             クイックメモ
  manifest.json, icon-*  ホーム画面用のアイコンと設定
  sql/                   データベースの設定（記録用の写し）
  functions/             Supabase の Edge Function（claude-proxy・quick-capture）
budget/
  index.html             本体の画面の部品（HTML）
  budget.css             見た目
  budget-app.js          状態・ログイン・読み込み・画面の切り替え
  budget-dashboard.js    ダッシュボード・主要資産・バックアップ
  budget-tx.js           明細の一覧・編集・立替精算
  budget-import.js       取り込み・メモ確認・照合
  budget-rules.js        カテゴリと読み替えルール
  budget-start.js        起動（必ず最後に読み込む）
  budget-core.js         読み込み・分類・集計の処理
  budget-records.js      給与明細とインフラ
  budget-charts.js       グラフ
  quick.html             クイック入力（本体と同じアプリの1画面。左上の「← ホーム」と本体の「＋ クイック入力」で行き来する）
  manifest.json, icon-*  ホーム画面用のアイコンと設定
  sql/                   データベースの設定（001〜010、記録用の写し）
  gas/aupay-mail.gs      au PAY の利用通知メールを家計簿に送る Google Apps Script
study/
  index.html             本体
  quick.html             クイック報告
  study-core.js          本体とクイック報告で共通の処理
  manifest*.json, icon-* ホーム画面用のアイコンと設定
  sql/                   データベースの設定（記録用の写し）
books/
  index.html, quick.html 前の URL（ホーム画面のアイコンや共有メニュー）から来た人を shelf/ に移すだけのページ
shelf/
  index.html             本体の画面（本棚・詳細・編集・追加・集計・設定）
  quick.html             前の「本を追加」アイコンから来た人を、本体の追加タブに移すだけのページ
  books.css              見た目
  books-core.js          絞り込み・並べ替え・集計など、画面に依存しない処理
  books-app.js           本体の画面の処理
  books-add.js           追加タブ
  books-notes.js         読書メモ（自動保存して Notion の🌟内容メモに反映）
  books-shops.js         お店タブ（行きたい店）と、追加に食べログのリンクを貼ったときの登録画面
  books-items.js         持ち物タブ（欲しい・持っている・手放した）
  books-movies.js        映画・舞台の登録画面
  manifest.json, icon-*  ホーム画面用のアイコンと設定
  sql/                   データベースの設定（001〜010、記録用の写し）
  functions/             Supabase の Edge Function（book-sync・book-lookup・book-write・book-notes-push・book-webhook・shop-sync・item-sync・movie-lookup。shop-lookup は試しただけで未使用）
```

ビルドの手順はありません。分けた JS は読み込む順に変数と関数を共有し、読み込んだ直後に動く処理は `*-start.js` に置きます。直したファイルは `index.html` の `?v=` の番号を上げます。素の HTML と JavaScript だけで動きます。Supabase のライブラリは CDN（jsDelivr）から、版を固定して読み込んでいます。版を上げるときは、全ページの番号をそろえて変えます。
文字は端末に入っているフォントを使います。

## データの置き場所

- 4つのアプリとも、同じ Supabase プロジェクト「Tomoya Thought Memo」にデータを置いています。
- ログインはメールとパスワード（Supabase Auth）です。
- テーブルはアプリごとに分かれています。
  - メモ: `notes`, `folders`, `trash`, `user_settings`、添付ファイルは Storage の `attachments`
  - 家計簿: `budget_` で始まるテーブル
  - 学習: `study_` で始まるテーブル
  - 本棚: `book_` で始まるテーブル、表紙は Storage の `book-covers`（非公開）
- 本棚だけは、正本が Notion のインプットリストです。`book_items` は表示を速くするための写しで、ブラウザからは読むだけ。
  書き込み（追加・編集・読書メモの反映）は Edge Function が Notion に書き、写しを取り直します。
  Notion のトークンは Supabase の Edge Function の Secrets（`NOTION_TOKEN`）にだけ置きます。
  Notion の連携（インテグレーション）は、インプットリストと「Tag_Domain」（大分類）の両方のデータベースにつないでください。
  ステータスを読了のグループに変えると、空の読了日にその日付が自動で入ります。
  表紙は幅360pxに縮めて Storage に置きます（Notion の表紙は1200px前後で重いため）。検索用に Notion のページ本文の文字も写しに持ちます（画面には読み込まず、検索のときだけ使います）。
  縮小と本文の取り込みは少しずつ進むので、15分ごとの定時実行（books-backlog）が続きを進めます。この定時実行は、取り込みが終わると自動で止まります（今は止まっています）。
  Amazon のリンクからの追加は `book_inbox`（登録待ち）に入り、毎朝の定期処理が Amazon を開いて Notion にページを作ります
  （Supabase のサーバーからは Amazon が読めないため）。
- 毎晩の定時処理（pg_cron、時刻は UTC）: `books-nightly-sync`（18:30）、`books-nightly-notes`（18:45）、`shops-nightly-sync`（18:50）、`memo-delete-old-trash`（19:00）、`items-nightly-sync`（19:10）
- メモの Edge Function は `memo/functions/` に写しがあります（いま配置されているものの記録）。`claude-proxy` はメモの ✨ が使います（verify_jwt は入れたまま）。`quick-capture` は iPhone のショートカット（共有メニュー）からメモを保存するための受け口です（verify_jwt は切り、Secrets の `CAPTURE_TOKEN` で確かめる）。
- どのテーブルも RLS（行ごとの権限）で「ログイン中の本人の行だけ」読み書きできるようにしています。
- ページに書いてあるのは公開用の鍵（publishable key）だけです。管理用の鍵（service_role など）はリポジトリに入れないでください。
- 端末の中（localStorage）には、表示の設定や書きかけの下書きだけを置いています。

## データベースを作り直すとき

`*/sql/` の SQL は、いまの Supabase の設定を書き写した記録です。新しいプロジェクトに作り直すときは、Supabase の SQL Editor で次の順に流します。

1. `memo/sql/001_memo_schema.sql`、`memo/sql/002_trash_auto_cleanup.sql`（ゴミ箱の30日自動削除）、`memo/sql/003_performance.sql`
2. `budget/sql/001_kb_schema.sql` から `010_performance.sql` まで番号順（`007_reclassify_2026-12-05.sql` は既存データの修正なので、空のプロジェクトでは飛ばす）
3. `study/sql/001_study_schema.sql`
4. `shelf/sql/001_books_schema.sql`、`shelf/sql/002_books_cron.sql`（002 の URL は新しいプロジェクトのものに書き換える）、`shelf/sql/003_books_inbox.sql`、`shelf/sql/004_books_domain.sql`、`shelf/sql/005_books_perf.sql`、`shelf/sql/006_books_pins.sql`、`shelf/sql/007_books_nature.sql`、`shelf/sql/008_shops.sql`、`shelf/sql/009_items.sql`、`shelf/sql/010_performance.sql`

本棚の Edge Function は `shelf/functions/` にあります。配置するときは、各関数の `index.ts` と `_shared/` をいっしょに配置します
（いまの Supabase には、それぞれを `deno bundle` で1ファイルにまとめたものを置いています）。
`book-write` 以外は verify_jwt を切って配置し、中で本人か（または定時実行の合言葉か）を確かめます。
`book-write` は verify_jwt を入れたままにします。

そのあと、`common/app.js` の Supabase の URL と公開用の鍵（と、各ページの preconnect の URL）を、新しいプロジェクトのものに書き換えます。
`common/` のファイルを直したときは、各ページの `?v=` の番号を上げます。

テーブルの形を変えたときは、同じアプリの `sql/` に次の番号のファイルを足して、変更を記録してください。
