# Continuity Checker 設計方針（統合ロードマップ）

2026-12-30、Yunokizakiの提示を受けて整理した将来像。
現在の3系統（プロンプトレベルMVP／AI抽出＋状態遷移MVP／CLI状態遷移検査）を、
共通データモデルを中心に統合し、最終的には次の制作支援システムを目指す。

1. 絵コンテを読み込む
2. 各CUTの状態を抽出する
3. 前後の連続性を検査する
4. 問題箇所を制作者に提示する
5. 承認された状態を各CUTの生成プロンプトに反映する
6. 生成後の映像も再検査する

## A. 共通データモデル

3系統は「入力の形」が違うだけで、扱う対象は同じである。
共通モデルを中心に置き、各系統はその入出力アダプタになる。

```jsonc
{
  "scene_id": "CHURCH_01",
  "header": {                       // プロンプトレベルの共有ヘッダー
    "directives": [{"key": "キャラクター", "value": "短い黒髪ボウルカット…"}],
    "absent_items": ["旗"]
  },
  "environment": {"location": "教会", "time_of_day": "朝", "lighting": "窓光"},
  "characters": [{"id": "jeanne", "name": "ジャンヌ"}],
  "axes": [{                        // イマジナリーラインの定義
    "id": "axis_jeanne_priest",
    "between": ["jeanne", "priest"],
    "camera_side": "south"          // 基準となるカメラ側
  }],
  "shots": [{
    "shot_id": "S01",
    "prompt": "カットプロンプト原文",
    "overrides": [{"key": "照明", "value": "真昼の直射日光", "reason": "回想"}],
    "camera": {
      "axis_id": "axis_jeanne_priest",
      "side": "south",              // 軸のどちら側から撮るか
      "scale": "medium",            // wide / medium / close 等
      "angle": "eye_level",
      "movement": "static"
    },
    "state_snapshot": {             // ショット終了時点の状態
      "jeanne": {
        "wears": [{"item": "鎖帷子",
                   "condition": {"wet": 0, "dirty": 1, "damage": 0}}],
        "hands": {"left": null, "right": "剣"},
        "posture": "standing",      // 動作フェーズ（C節）
        "injuries": [],
        "screen_position": {"x": "left", "y": "center"},
        "gaze": {"target": "priest", "direction": "right"},
        "world_position": {"relative_to": "priest", "relation": "facing"}
      }
    },
    "state_changes": [/* 構造化イベント。差分の説明 */],
    "dialogue": [{"speaker": "jeanne", "text": "…", "uses_facts": []}],
    "known_facts_added": [],
    "provenance": {/* D節。抽出根拠・確信度・承認状態 */}
  }]
}
```

設計原則：

- **キー：値の照合が主役、自由文は参考**（v0.3.0で確定した方針を維持）
- 状態は「ショット終了時点」で統一する（現行CLIの定義を継承）
- 差分そのものは咎めず、**説明のない差分**だけを指摘する
- 宣言済みの意図的差異は隠さず分離表示し、結合出力へ反映する
- 既存3系統の入出力は、このモデルへの変換アダプタとして残す
  （プロンプトMVP＝header＋prompt、state-mvp＝抽出、CLI＝検査エンジン）

## B. カメラと空間の連続性

| 管理項目 | 検証内容 | 判定の考え方 |
|---|---|---|
| Screen Position | 画面内の左右・上下位置 | 同じ軸側で撮る限り、人物の左右は反転しない |
| Camera Axis | 180度ルール | `camera.side` が軸の基準側と違うカットを指摘。軸を越える描写（カメラ移動・人物の移動）があれば免罪 |
| Gaze Direction | 視線の方向 | 対話相手を見る視線は、相手の画面位置と整合する（左の人物は右を、右の人物は左を見る） |
| Character Position | 人物同士の相対位置 | `world_position.relation` の変化には移動イベントを要求 |
| Spatial Continuity | CUT間の空間的整合性 | 上記を束ねた総合判定。単独カットの正しさでなく前後関係で見る |

注意：画面位置や視線はプロンプト自由文からは確実に読めない。
絵コンテ取り込み時やAI抽出時に構造化し、人間が承認した値を正とする。
自由文からの推定は「参考」格下げの対象である。

## C. 時間と物理状態の管理

動作はフェーズの遷移グラフとして扱う。例：転倒。

```
standing → staggering（重心が崩れる）→ falling → kneeling（膝をつく）
        → rising（甲冑の重量で遅れる）→ standing
```

- フェーズの飛躍（standing → kneeling に falling がない等）を指摘する
- 甲冑・重い衣装では rising の所要カット数や遅れの描写を要求できる
  （物理条件はキャラクター定義側に持つ）
- 衣装の状態（濡れ・汚れ・破損）と負傷は**単調性**を持つ：
  乾く・洗う・直す・治療するイベントなしに元へ戻らない
- これらは現行の「衣装の巻き戻り」検出の一般化である

## D. AI抽出の信頼性

抽出結果はそのまま正にせず、来歴（provenance）を付けて人間に承認させる。

```jsonc
"provenance": {
  "jeanne.hands.right": {
    "value": "剣",
    "source_text": "右手に剣を構える",   // 根拠となった文章
    "confidence": 0.92,                  // AIの確信度
    "status": "proposed",                // proposed / approved / edited / rejected
    "extractor": "model-name"
  }
}
```

- 確信度が低い項目は検査の前提にせず、先に確認を求める
- 人間が修正した値は `edited` として残し、再抽出で上書きしない
- 承認済み状態だけが生成プロンプトへ反映される

### APIキーの扱い

- 個人利用の試作では、利用者自身のキーをブラウザで使う方式（BYOK）が合理的。
  キーは保存しない／sessionStorageまで、エクスポートJSONに含めない
- エンドポイントを任意指定できる現方式は、キーの送信先を
  利用者自身が確認する必要がある。画面上でその旨を明示する
- 公開サービス化する場合は、サーバー側でのキー管理・利用制限・
  送信先の固定が必須。ブラウザ直接方式のまま公開しない

## 優先度と段階

| 優先度 | 機能 | 目的 | 最初の到達点 |
|---|---|---|---|
| 1 | 共通データモデル | 3系統の統合 | スキーマ定義＋既存3系統のアダプタ、往復変換テスト |
| 2 | 空間・カメラ連続性 | 映像的な破綻の防止 | 軸・画面位置・視線の構造化入力と180度ルール判定 |
| 3 | 物理状態遷移 | 動作の連続性 | フェーズグラフと衣装状態の単調性判定 |
| 4 | 状態スナップショット自動生成 | 入力負担の軽減 | 前カット状態の継承＋差分だけの編集UI |
| 5 | 絵コンテMarkdown取り込み | 制作工程との接続 | 既存の絵コンテ形式（前提＋CUT見出し）のパーサ |
| 6 | 生成AIとの連携 | 生成前の自動検査 | 承認状態から生成プロンプトを組み立て、生成後に再検査 |

各段階で、実データ（ジャンヌ教会シーン等）によるレビュー往復と
回帰テスト追加を必須とする。検出なしは継続性の保証ではない。
