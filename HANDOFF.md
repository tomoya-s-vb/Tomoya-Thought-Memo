# 引き継ぎ資料：4つのアプリの見直しと合理化（2026-12-25 時点）

別のセッション（Claude Code・Duet など）で、このリポジトリの合理化を進めるための資料です。
2026-12-25 に main（5916f8d）を一通り調べた結果と、合理化の案をまとめています。
**この資料を書いた時点では、どの案もまだ手を付けていません。** 終わったら、この資料は消して構いません。

---

## 進み具合（2026-12-25、作業ブランチ claude/epic-galileo-mrmavf。main は未反映）

- 案1（README）: 済み。
- 案4: 文字の読み込みをやめ、supabase-js を 2.121.0 に固定した（偽の Supabase で7ページの表示を確認。実際の CDN とログイン後の操作は未確認）。
- 案4のデータベース: **未適用**（本番を変えるので、ユーザーの了承待ち）。流す SQL は下のとおり。適用したら各アプリの `sql/` に次の番号で記録する。

```sql
-- memo
alter policy "individual access" on public.notes using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
alter policy "individual access" on public.trash using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
alter policy "individual access" on public.folders using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
alter policy "individual access" on public.user_settings using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
create index if not exists notes_folder_id_idx on public.notes (folder_id);
create index if not exists notes_user_id_idx on public.notes (user_id);
create index if not exists trash_user_id_idx on public.trash (user_id);
create index if not exists folders_user_id_idx on public.folders (user_id);
-- budget
create index if not exists budget_imports_user_id_idx on public.budget_imports (user_id);
create index if not exists budget_settlements_user_id_idx on public.budget_settlements (user_id);
-- shelf
create index if not exists book_pins_user_id_idx on public.book_pins (user_id);
```

---

## 1. 進め方の約束（ユーザーとの取り決め）

- 返答は丁寧な日本語（敬語）で。専門用語はかみ砕いて説明する。
- 作業は作業用ブランチで行い、**main には、ユーザーが「main に入れてください」と言ったときだけ入れる**。
  - 入れる手順：origin/main を取ってきて、作業用ブランチを main に merge し、push する。
  - main は別のセッションからも更新されている。作業の前に必ず origin/main の最新から始めること。
- コミットメッセージは日本語。何をなぜ変えたかを書く。
- 銀行の明細 CSV など、個人情報を含むデータはリポジトリに入れない。公開もしない。
- 画面の確認は、Playwright と「偽の Supabase」（supabase-js の代わりに読み込ませる、メモリ上の小さな模造品）で行ってきた。
  ただし、そのテスト用スクリプトはリポジトリには入っていない（前のセッションの一時フォルダにあっただけ）。
  必要なら作り直すこと。作り方の要点は「7. 確かめ方」にある。

## 2. 全体像

- GitHub Pages で公開。ビルドの手順はなく、素の HTML と JavaScript だけ。
- データは4つとも同じ Supabase プロジェクト（ID：`itvumfppblhirvbuynwt`）に置く。
  テーブルは27個で、どれも RLS（行ごとの権限）で本人だけが読み書きできる。
- 詳しいフォルダ構成とデータの置き場所は `README.md` にある。ただし README は古い部分がある（案1を参照）。

| アプリ | フォルダ | 作り | 大きさの目安 | 主なデータ（2026-12-25） |
|---|---|---|---|---|
| Tomoya Memo | `memo/` | `index.html` 1ファイルに見た目・画面・処理が全部入っている | 約178KB | notes 165件、trash 125件 |
| Tomoya Budget | `budget/` | `index.html` に見た目と画面の処理（約146KBのJS）＋ `budget-core.js`・`budget-charts.js`・`budget-records.js` | 本体だけで約193KB | budget_transactions 5,556件 |
| Tomoya Study | `study/` | `index.html`・`quick.html` と共通の `study-core.js` | 約66KB | study_items 3件、study_logs 0件 |
| Tomoya Shelf | `shelf/` | 見た目（`books.css`）と処理を役割ごとに `books-*.js` 7ファイルに分けてある | 合計約190KB | book_items 603件、belonging_items 189件、shop_items 2件 |

- 本棚（Shelf）だけは **Notion が正本**で、Supabase は表示を速くするための写し。書き込みは Edge Function が Notion に書く。
- ページの種類：本体4つ、クイック入力3つ（`memo/quick.html`・`budget/quick.html`・`study/quick.html`）、
  古い URL から移すだけのページ5つ（直下の `index.html`・`quick.html`、`books/index.html`・`books/quick.html`、`shelf/quick.html`）。
- Supabase の Edge Function（11個）：
  `book-sync`・`book-lookup`・`book-write`・`book-notes-push`・`book-webhook`・`shop-sync`・`item-sync`・`movie-lookup`・`shop-lookup`・`claude-proxy`・`quick-capture`
- 毎晩の定時処理（pg_cron、5本、時刻は UTC）：
  `books-nightly-sync`（18:30）、`books-nightly-notes`（18:45）、`shops-nightly-sync`（18:50）、`memo-delete-old-trash`（19:00）、`items-nightly-sync`（19:10）

## 3. 合理化の案（おすすめ順）

ユーザーには「1 → 4 → 2・3 の順。5 は確認が取れてから」と提案してある。どれから進めるかはユーザーに確認すること。

### 案1. README を今の中身に合わせる（手間：小）

README のうち、今の中身と合っていないところ：
- 59行目「3つのアプリとも」→ 今は4つ。
- 51行目 `shelf/sql/` を「001〜002」としている → 実際は `001_books_schema.sql` から `009_items.sql` まで9つ。
- 「データベースを作り直すとき」の 4. に、`shelf/sql/007_books_nature.sql`・`008_shops.sql`・`009_items.sql` が抜けている。
- 52行目の Edge Function の一覧に、`item-sync`・`movie-lookup` が抜けている。リポジトリにない `claude-proxy`・`quick-capture` にも触れていない（案5）。
- `shelf/` のファイル一覧に `books-items.js`（持ち物タブ）と `books-movies.js`（映画タブ）が抜けている。
- 72行目「15分ごとの定時実行（books-backlog）」→ 今の pg_cron にこの処理はない。
  `shelf/sql/005_books_perf.sql` の `book_backlog_tick()` は、取り込みが終わると自分で `books-backlog` を止める作りなので、もう終わって止まったと思われる。
  README には「取り込みが終わると自動で止まる（今は止まっている）」と書き添える。今ある5本は「2. 全体像」のとおり。

### 案2. 7ページに繰り返し書かれている部品を共通のファイルにまとめる（手間：中）

次のものが、本体とクイック入力の7ページ（`memo/index.html`・`memo/quick.html`・`budget/index.html`・`budget/quick.html`・`study/index.html`・`study/quick.html`、本棚は `shelf/books-app.js`）にほぼ同じ形で書かれている。
- Supabase の接続先と公開用の鍵（例：`memo/index.html` 685行目、`budget/index.html` 673行目、`study/index.html` 396行目、`budget/quick.html` 204行目、`memo/quick.html` 140行目、`study/quick.html` 201行目、`shelf/books-app.js` 3行目）。
- ログインの画面（`#login-box` など）と処理（`signInWithPassword`）。
- 色と文字の設定（`:root` の `--bg`・`--surface`・`--text` など。ライト・ダークの両方）。
- 小さな道具（`esc`・`toast` など）。

案：直下に `common/`（例：`common/theme.css`・`common/supabase.js`・`common/auth.js`）を作り、各ページから読み込む。
- 利点：色や接続先を1か所で直せば全アプリに効く。各ページが短くなり、AI が直すときの読み違いも減る。
- 注意：
  - ユーザーは直下を `memo`・`budget`・`study`・`shelf` が並ぶ形に整理したいと言っていた。`common/` を足してよいかは確認すること。
  - クイック入力は起動の速さを大事にしている。前回のログイン情報が端末にあれば、Supabase の読み込みを待たずに入力画面を出す作り。この動きを崩さないこと。
  - 家計簿のクイック入力は「本体と同じアプリの1画面」という扱い（`budget/quick.html` 12行目のコメント）。

### 案3. 大きな1ファイルを役割ごとに分ける（手間：中〜大）

- `memo/index.html`（約178KB）と `budget/index.html`（約193KB、うち約146KBが中に書かれた JS）を、本棚と同じように CSS と JS のファイルに分ける。
- 利点：変わっていない部分を端末が覚えておけるので、2回目以降の表示が軽くなる。1ファイルが小さくなり、直しやすくなる。
- 案2と合わせて進めるのが効率的。
- 分けたファイルには、ほかと同じく `?v=番号` を付けて、更新が端末に届くようにする。

### 案4. 表示を速く・壊れにくくする小さな修正（手間：小）

- **文字**：メモ本体（`memo/index.html`）だけは、Google の文字を読み込まずに端末の文字を使う形に変えてある。
  ほかの6ページ（`budget/index.html`・`budget/quick.html`・`memo/quick.html`・`study/index.html`・`study/quick.html`・`shelf/index.html`）は、まだ毎回 `fonts.googleapis.com` から読み込んでいる。メモ本体と同じ形にそろえる。
- **supabase-js の版**：全ページが `https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/...` を読み込んでいる。
  これは「版2のうち最新」なので、配布元の更新で、ある日突然動きが変わることがある。決まった版（例：`@2.x.y`）に固定する。
- **データベース**：Supabase の点検機能（performance）の指摘への対応。
  - メモの4テーブル（`notes`・`trash`・`user_settings`・`folders`）の RLS が `auth.uid() = user_id` の形になっている。
    ほかのアプリと同じ `(select auth.uid()) = user_id` に書き直す（行ごとに確認し直さずに済むので速くなる）。
  - 索引のない外部キー：`notes.folder_id`・`notes.user_id`・`trash.user_id`・`folders.user_id`・`budget_imports.user_id`・`budget_settlements.user_id`・`book_pins.user_id`。
  - 変えたときは、そのアプリの `sql/` に次の番号のファイルを足して記録する（例：`memo/sql/003_...sql`）。

### 案5. 使っていないもの・記録のないものの片付け（手間：小、先にユーザーへ確認）

- `shop-lookup`：README に「試しただけで未使用」とある。Supabase の配置と `shelf/functions/shop-lookup/` を消してよいか確認する。
- `claude-proxy`：メモアプリの ✨（AI に質問・整理・記事化）が使っている（`memo/index.html` 841〜845行目あたり）。
  ところが中身がリポジトリにない。Supabase から中身を取り出して `memo/functions/claude-proxy/` などに写しておく。
  鍵などの秘密は Secrets にあるはずなので、コードに秘密が書かれていないかも確かめる。
- `quick-capture`：リポジトリのどこからも呼ばれていない。iPhone のショートカットなど外から使っている可能性があるので、**消す前に必ずユーザーに聞く**。
  使っていれば、中身をリポジトリに写す。
- 移すだけのページ5つ：ユーザーがホーム画面のアイコンを新しい場所で追加し直したあとなら、消してよい。消す前に確認する。

### 案6. ユーザー本人の操作が要るもの

- Supabase の「Leaked Password Protection」（流出したことのあるパスワードを使えなくする機能）がオフ。Supabase の管理画面で切り替える。

## 4. あえて変えない方がよいもの

- **本棚の名前**：ファイル名やテーブル名・関数名が、改名前の `books-*`・`book_*`・`book-*` のまま。
  Notion との連携や毎晩の処理が名前でつながっているので、見た目のための改名は割に合わない。
- **`budget_inbox_push`**：点検機能（security）から「ログインなしで呼べる SECURITY DEFINER の関数」と指摘される。
  これは au PAY の利用通知メールを Google Apps Script（`budget/gas/aupay-mail.gs`）から送り込むための受け口。
  鍵のハッシュで本人を確かめる作りで、意図どおり。
- **`book_config` に RLS のルールがない**：サーバー側（Edge Function）だけが読む設定なので、ブラウザから読めないのは意図どおりと思われる。念のため、変える前に確かめること。

## 5. 気をつけること（これまでにはまったところ）

- **iPhone のホーム画面のアイコンは、追加したときの画像が残る。** アイコンを変えたら、参照に付けた `?v=番号` を上げる。
  ユーザーにも、アイコンを削除して追加し直す必要があると伝える。
- アイコンは、本体＝黒地に白い角丸の枠と白い記号、クイック入力＝黒地に白い丸と黒い記号、という見分け方にそろえてある。
  ダークモード・色合い調整でも見えるように黒地にしている。本棚のアイコンは別のセッションで作られたもの。
- 学習アプリの「朝の部」は 7:30 まで、週の目標は5日（ユーザーの指定）。
- 家計簿は、開くと最初に「明細」が出る（ユーザーの指定）。

## 6. 未解決の確認事項（ユーザーに聞く）

1. 案1〜5のうち、どれから進めるか。
2. `quick-capture` を、iPhone のショートカットなどから使っているか。
3. 直下に `common/` フォルダを足してよいか（案2）。
4. 移すだけのページ5つを、もう消してよいか（ホーム画面のアイコンを追加し直したか）。

## 7. 確かめ方（前のセッションのやり方）

- Playwright で各ページを開き、`supabase-js` の読み込みを、メモリ上のテーブルで動く偽物に差し替えて操作を試した。
- 偽物に必要なもの：
  - `from(table)` に `select`・`insert`・`upsert`・`update`・`delete`・`eq`・`in`・`gte`・`order`・`range`・`single`・`maybeSingle` など
  - `auth.getSession`・`signInWithPassword`・`onAuthStateChange`
  - メモ用に `channel()`・`realtime.setAuth`・`functions.invoke`
- メモは `crypto.randomUUID` を使うので、テストのページは https の URL で開く。
- 画面は、パソコン（幅1280px）・ダークモード・スマホ（幅390px）の3つで見た。
