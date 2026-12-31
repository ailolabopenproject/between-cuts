# Between Cuts

*Continuity Supervisor for AI Video*

カットとカットの間で起きる継続性の破綻を、生成前に見つけるツール。
ベータ版（v0.7）です。

- こんな人向け：AI動画・漫画・絵コンテを複数カットで作り、カット間の破綻を生成前に潰したい人
- こんな悩みを解決する：カットが変わったら髪色が変わっていた、封筒が左右の手をワープする、脱いだコートが復活する、夕暮れのはずが真昼になる、まだ知らないはずの情報をセリフで言ってしまう
- できること：共有ヘッダーとカット間プロンプトの矛盾検出、状態遷移・カメラ軸（180度ルール）・画面位置・視線・姿勢フェーズ・衣装状態の検査、絵コンテMarkdown取り込み、承認済み状態だけを反映した生成プロンプト出力。自動修正はせず確認候補として報告する
- 検出なしは継続性の保証ではない（記録されていない差分は検出できない）

> **Between Cuts** finds continuity breaks between shots *before* you
> generate them: hair color drifting between cuts, a prop warping from
> one hand to the other, a removed coat coming back, dusk turning into
> midday, a character speaking as if they already knew a secret.
> It checks prompt contradictions, state transitions, camera axis
> (the 180-degree rule), screen position, gaze, posture phases and
> costume condition, and only lets human-approved state into your
> generation prompts. No findings is not a guarantee of continuity.

## 入口は2つ

### 1. プロンプト検査画面 `mvp/index.html`（まずはこちら）

ログインもDBもAPIもなしの静的HTML 1ファイル。スマホのブラウザでそのまま開ける。

1. **共有ヘッダー**（キャラ・照明・スタイル等の全体指定、`キー：値` 形式）
2. **カットごとのプロンプト**＋意図的な差異の宣言欄
3. **矛盾レポート**：疑い（高／中／低）・該当カット・理由・修正ヒントと、
   宣言済みの意図的差異を分けて表示
4. **生成用プロンプト**：ヘッダー結合済み。意図的差異はヘッダーの該当行を置き換える

判定は決定的な照合のみ（AI抽出なし）。

- ヘッダーとの衝突：`キー：値` の突き合わせ（疑い「高」）が主役。
  自由文中の既知語彙（髪色・髪の長さ・髪型・瞳・時間帯・照明・画風・
  色調・天気・動きの質・質感）は補助で、「自由文参考」として疑い「中」まで。
  同字異義（人名・複合語・比喩）の誤検出を避けきれないためである。
  同義語は正規化するので「夕暮れ」→「夕方」はドリフトにならない
- 「なし／持たない／入れない」宣言の違反と、ヘッダー内部の矛盾
  （例：「旗なし」と「旗の重み」の同居）
- カット同士の変化：ヘッダー未定義の属性の変化、小道具の左右遷移、
  所持品の有無の反転。カメラ・構図・ポーズ・表情等の可変属性は咎めない。
  「持ち替え」「着替え」「翌朝」等の遷移が書かれていれば咎めない
- 意図的差異：宣言欄、または本文中の行頭の `【意図的差異】` /
  `意図的差異：` / `@override` / `cleaner:allow` で宣言すれば衝突ではなく
  意図的差異として一覧に出る（隠さず見せる）。文中の言及
  （「意図的差異はなし」等）では行は消えない。宣言は対応するカテゴリだけを
  免罪する（照明の宣言で髪色のドリフトは消えない）。値で宣言した差異は、
  結合出力でヘッダーの該当語を置き換える
- 遷移語の免罪も対象に限定する。「剣を持ち替える」で封筒の左右移動は
  免罪されず、「着替え」で時間帯の変化は止まらない

### 2. 統合画面 `mvp/studio.html`（実験的）

絵コンテMarkdown取り込み → カットごとの状態編集・承認 → 前カットからの
状態継承 → 空間・物理の検査 → 生成プロンプト出力 → Markdownレポート保存、
までを1画面で行う。状態編集は現状JSON直書きなので、慣れた人向け。

AI抽出（任意・BYOK）：OpenAI互換エンドポイントへカット本文だけを送り、
結果は根拠文章・確信度付きの未承認（proposed）として入る。
承認するまで生成プロンプトには反映されず、人間の修正は再抽出で
上書きされない。APIキーはタブのセッション内だけに保持する。
**実APIでの動作は未検証**であり、公開サービスとして使う場合は
サーバー側のキー管理と利用制限が必要である。

## 共通データモデルと検査

3つの系統（プロンプト検査・AI抽出＋状態遷移・CLI）は、共通データモデル
（`model/model.js`、`model/schema.json`）を中心にアダプタでつながる。
設計は `DESIGN.md` に記録した。

- **空間・カメラ**（`model/spatial.js` / `spatial.py`）：180度ルール、
  画面位置の反転、視線と相手の画面位置の不整合、相対位置の変化。
  カメラの回り込み・移動描写があれば軸越えを咎めない
- **物理状態**（`model/physical.js` / `physical.py`）：姿勢フェーズの
  遷移グラフ（転倒の一連動作等）と飛躍検出、衣装の濡れ・汚れ・破損と
  負傷の単調性（回復描写なしの巻き戻り検出）
- **継承と退場**：前カットの状態をフィールド単位で継承し、退場は
  `shot.exits` で明示する（記載漏れと区別する）
- **生成プロンプト**：承認状態をフィールド単位で判定する。
  approved / edited は反映、proposed / rejected は反映せず報告、
  来歴なしは手動入力として反映しつつ報告する。
  overrides は同じキーのヘッダー行を置き換える
- **生成後の再検査**：観測された状態と期待状態を照合する。
  ただし生成映像そのものの解析（動画から人物・衣装・位置を観測する機能）は
  未実装である

## CLI

```bash
python3 continuity.py examples/broken-scene.json   # ERROR 2件 / WARN 2件、終了コード1
python3 continuity.py examples/fixed-scene.json    # 検出なし、終了コード0
python3 continuity.py examples/model-scene.json    # 共通モデル形式（空間・物理も検査）
python3 continuity.py scene.json --json            # 機械可読な出力
python3 continuity.py scene.json --strict          # WARNでも終了コード1
```

依存ライブラリなし（Python 3.10+）。

## 設計の核

**snapshot は「ショット終了時点の状態」、state_changes は「その差分の説明」。**
チェッカーは差分そのものではなく「説明のない差分」を咎める。
だから意図的な変化は、記録さえすれば通る。自動修正はしない。
根拠と修正案を出すだけである。

## 限界（正直に）

- **検出なしは継続性の保証ではない。** 記録されていない差分は検出できない
- 言い換え・比喩によるドリフトは自由文照合では読み取れない。
  日本語の語彙照合である以上、人名や複合語のような同字異義の誤検出は
  完全には避けられない。代表例は除外しているが、新しい語では起こり得る
- 空間・物理の判定は構造化入力が前提で、自由文からの推定はしない
- 姿勢グラフは手書きの許容表で、表にない動作は判定対象外になる
- 絵コンテ取り込みは「前提の箇条書き＋CUT見出し」形式が前提で、
  書式が違う絵コンテは取りこぼす
- 品目の同一性は名前の文字列一致。同じ品目が複数ある場面では
  名前で区別する必要がある
- 生成映像の解析は未実装。生成後の再検査は、観測状態を人間または
  AIが入力した場合にのみ働く

## 検証

主張はテストで裏付ける。画面のサンプルは架空の例である。

```bash
node test_mvp.js                    # プロンプト検査（76件）
node test_model.js                  # 共通モデルの往復変換（23件）
node test_spatial.js                # 空間・カメラ判定（9件）
node test_pipeline.js               # 物理・継承・絵コンテ・生成連携（21件）
python3 -m unittest test_continuity # CLI（16件）
```

## ケーススタディ

`REVIEW-jeanne.md` に、実制作の絵コンテ（ジャンヌ教会シーン5カット）を
使ったレビュー記録がある。実データでは真の指摘1件・誤検出0件、
制作史で実際に起きた破綻6種を植えた変異版では修正後6/6を検出した。

## ライセンス

MIT License（Copyright Hibari Yunokizaki, 2026）

## 関連ツール

「AIに任せる前の点検」をテーマにした姉妹ツールです。

- [OHAYOチェック](https://github.com/ailolabopenproject/ohayo-check) — 会話の前に、AIの指示やメモリが矛盾・重複・期限切れで散らかっていませんか。健康診断書の形で点検し、掃除は承認してから行います。
- [Prompt Cleaner](https://github.com/ailolabopenproject/prompt-cleaner) — プロンプトを直すたびに古い指示が残って矛盾していませんか。重複・矛盾・デッドコードを、自動削除せず確認候補として出します。
- [Unlimited Skills Workshop](https://github.com/ailolabopenproject/unlimited-skills-workshop) — skillを入れたいけど、どれを選べばいいか分かりませんか。「無駄のない80%」の最小構成と、不採用リスト・残り20%の代償を示します。
- [AI Literacy Open Lab](https://github.com/ailolabopenproject/ai-literacy-openproject-) — これらの道具の土台にある、AIリテラシーと4Dフレームワークの教材・研究です。
