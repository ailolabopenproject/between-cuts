#!/usr/bin/env node
/* mvp/index.html のコア関数のテスト。実行: node test_mvp.js
   Positive / Negative / Adversarial の3分類で、READMEの主張を検証する。 */
"use strict";
const fs = require("fs");
const path = require("path");
const html = fs.readFileSync(path.join(__dirname, "mvp", "index.html"), "utf8");
let core = html.split("/* CORE START")[1].split("/* CORE END */")[0];
core = core.slice(core.indexOf("*/") + 2);
const {analyzePrompts, composePrompts} =
  eval(core + "\n;({analyzePrompts, composePrompts})");

let passed = 0, failed = 0;
function check(name, cond) {
  if (cond) { passed++; }
  else { failed++; console.log("FAIL:", name); }
}
const HEADER = [
  "キャラクター：短い黒髪ボウルカット、鎖帷子と白い胸当て、青い前垂れに金色の百合紋",
  "照明：夕暮れ、街灯の暖かい光",
  "スタイル：水彩アニメ、暖色の色調",
].join("\n");
const cut = (prompt, overrides = "") => ({prompt, overrides});
const titles = r => r.findings.map(f => f.title);

/* ---------- Positive: 検出すべきものを検出する ---------- */
const broken = analyzePrompts(HEADER, [
  cut("正面から歩いてくる。左手に封筒を持つ。"),
  cut("茶髪ロングヘアの少女が右手に封筒を持つ。真昼の直射日光が差す。"),
  cut("回想。照明：真昼の直射日光", "照明：真昼の直射日光（回想）"),
  cut("写真風の実写、寒色の色調。封筒なしで振り返る。"),
], {});
check("ドリフト入りサンプルは8件", broken.findings.length === 8);
check("回想カットは衝突にならない",
  !broken.findings.some(f => f.shot_id === "S03"));
check("意図的差異が1件分離される", broken.intentional.length === 1);
check("左右遷移を検出", titles(broken).some(t => t.includes("左右遷移")));
check("有無の反転を検出", titles(broken).some(t => t.includes("有無の反転")));

const directive = analyzePrompts(HEADER, [cut("照明：真昼の直射日光\n歩く。")], {});
check("キー：値の全体指定衝突を検出",
  titles(directive).some(t => t.includes("全体指定との衝突")));

const standalone = analyzePrompts(HEADER, [cut("歩いてくる。")], {standalone: true});
check("単体生成の指定漏れを3件検出", standalone.findings.length === 3);

/* ---------- Negative: 咎めるべきでないものを咎めない ---------- */
const fixed = analyzePrompts(HEADER, [
  cut("正面から歩いてくる。左手に封筒を持つ。"),
  cut("両手で重い旗を掲げる。甲冑の重さで膝が沈む。"),
  cut("回想。照明：真昼の直射日光", "照明：真昼の直射日光（回想）"),
  cut("夕方の街灯の下、封筒を左手に持って振り返る。旗は置いた。"),
], {});
check("整ったサンプルは検出なし", fixed.findings.length === 0);
check("夕暮れ→夕方は同義でドリフトにならない",
  analyzePrompts(HEADER, [cut("夕方の街灯の下を歩く。")], {}).findings.length === 0);
check("カメラの変化は咎めない",
  analyzePrompts(HEADER, [cut("カメラ：正面。歩く。"), cut("カメラ：背後。歩く。")], {})
    .findings.length === 0);
check("持ち替えの描写があれば左右遷移を咎めない",
  analyzePrompts(HEADER, [
    cut("左手に封筒を持つ。"), cut("封筒を右手に持ち替えて歩く。")], {})
    .findings.length === 0);
check("本文中のcleaner:allow宣言を受ける",
  analyzePrompts(HEADER, [cut("真昼の直射日光。\ncleaner:allow 照明：真昼（回想）")], {})
    .findings.length === 0);

/* ---------- Adversarial: すり抜け・誤検出の境界 ---------- */
check("「黒髪ではない茶髪」はドリフトとして検出",
  analyzePrompts(HEADER, [cut("黒髪ではない茶髪の少女。")], {})
    .findings.some(f => f.title.includes("髪色")));
check("朝食の「朝」は時間帯ドリフトにならない",
  analyzePrompts(HEADER, [cut("朝食を食べる。夕暮れの街灯。")], {})
    .findings.length === 0);
check("夜明けは朝として扱い、夕暮れとのドリフトを検出",
  analyzePrompts(HEADER, [cut("夜明けの光の中で歩く。")], {})
    .findings.some(f => f.title.includes("時間帯")));
check("部分一致でも髪型が違えば衝突",
  analyzePrompts(HEADER, [cut("キャラクター：黒髪ロングヘア、鎖帷子")], {})
    .findings.length > 0);
check("重い旗と旗は同一物として有無の反転を検出",
  analyzePrompts(HEADER, [
    cut("両手で重い旗を掲げる。"), cut("旗なしで歩く。")], {})
    .findings.some(f => f.title.includes("有無の反転")));

/* ---------- 実データレビュー（ジャンヌ教会シーン）由来の回帰 ---------- */
const JEANNE_HEADER = [
  "キャラクター：短い黒髪ボウルカット、鎖帷子、白い胸当て、左腰の鞘入り剣",
  "旗：今回はなし。教会の場面では旗を持たない",
  "物理：甲冑の重さ（跳ねない、低い重心、膝つきで沈む）",
  "スタイル：水彩と色鉛筆の質感、歴史アニメ。甲冑は鏡のように光らせない",
  "場所：石造り教会。身廊は長椅子なしで石畳、祭壇に十字架と蝋燭",
  "照明：朝の光が窓から斜めに差す",
].join("\n");
check("「なし」宣言の違反（旗の持ち込み）を検出",
  analyzePrompts(JEANNE_HEADER, [cut("ジャンヌが旗を持つ。祭壇へ進む。")], {})
    .findings.some(f => f.title.includes("なし」宣言の違反")));
check("「旗は持たない」は違反にならない",
  analyzePrompts(JEANNE_HEADER, [cut("旗は持たない。祭壇へ進む。")], {})
    .findings.length === 0);
check("ヘッダー内部の矛盾（旗なしと旗の重みの同居）を検出",
  analyzePrompts(JEANNE_HEADER + "\n物理補足：旗の重みと風の抵抗", [cut("歩く。")], {})
    .findings.some(f => f.title.includes("ヘッダー内部の矛盾")));
check("英語ブリーフ（short black bowl cut / never bounces）は誤検出なし",
  analyzePrompts(JEANNE_HEADER, [cut(
    "Short black bowl cut, chainmail. She never bounces or floats. " +
    "Low center of gravity. Candle flames lean. Morning light. " +
    "Watercolor and colored-pencil texture, armour not mirror-shiny.")], {})
    .findings.filter(f => f.level === "高").length === 0);
check("軽やかに跳ねる動きのドリフトを検出",
  analyzePrompts(JEANNE_HEADER, [cut("軽やかに跳ねながら駆け寄る。")], {})
    .findings.some(f => f.title.includes("動き")));
check("鏡のように光る甲冑の質感ドリフトを検出",
  analyzePrompts(JEANNE_HEADER, [cut("鏡のように光る甲冑で進む。")], {})
    .findings.some(f => f.title.includes("質感")));
check("knight の night を時間帯と誤検出しない",
  analyzePrompts(JEANNE_HEADER, [cut("A knight walks in morning light.")], {})
    .findings.length === 0);

/* ---------- Yunokizakiレビュー（2026-12-30）由来の回帰 ---------- */
const declared = analyzePrompts(HEADER, [
  cut("金髪の少女。真昼の直射日光", "照明：真昼の直射日光（回想）")], {});
check("照明の宣言で髪色ドリフトまで消えない",
  declared.findings.length === 1
  && declared.findings[0].title.includes("髪色"));
check("宣言を外すと髪色・時間帯・照明の3件",
  analyzePrompts(HEADER, [cut("金髪の少女。真昼の直射日光")], {})
    .findings.length === 3);
check("右手で掲げる形の左右遷移を検出",
  analyzePrompts(HEADER, [
    cut("左手に封筒を持つ。"), cut("封筒を右手で掲げる。")], {})
    .findings.some(f => f.title.includes("左右遷移")));
check("剣の持ち替えで封筒の左右移動を免罪しない",
  analyzePrompts(HEADER, [
    cut("左手に封筒を持つ。"),
    cut("剣を持ち替える。封筒を右手で掲げる。")], {})
    .findings.some(f => f.title.includes("左右遷移")));
check("封筒自体の持ち替えは免罪する",
  analyzePrompts(HEADER, [
    cut("左手に封筒を持つ。"), cut("封筒を右手に持ち替えて掲げる。")], {})
    .findings.length === 0);
check("着替えで時間帯のカット間変化まで止めない",
  analyzePrompts("キャラクター：黒髪", [
    cut("夕暮れの路地を歩く。"), cut("着替えて、真昼の路地を歩く。")], {})
    .findings.some(f => f.title.includes("時間帯")));
check("翌朝なら時間帯の変化を咎めない",
  analyzePrompts("キャラクター：黒髪", [
    cut("夕暮れの路地を歩く。"), cut("翌朝、真昼の路地を歩く。")], {})
    .findings.length === 0);
check("暁の光を朝として読む",
  analyzePrompts(HEADER, [cut("暁の光の中で歩く。")], {})
    .findings.some(f => f.title.includes("時間帯")));
check("宵闇を夜として読む",
  analyzePrompts(HEADER, [cut("宵闇に包まれて歩く。")], {})
    .findings.some(f => f.title.includes("時間帯")));
check("旗手は「旗なし」違反にならない",
  analyzePrompts(JEANNE_HEADER, [cut("旗手を見上げる。")], {})
    .findings.length === 0);
check("旗は置いたは「旗なし」違反にならない",
  analyzePrompts(JEANNE_HEADER, [cut("旗は置いた。祭壇へ進む。")], {})
    .findings.length === 0);
check("夜空のような青い瞳は時間帯ドリフトにならない",
  analyzePrompts(HEADER, [cut("夜空のような青い瞳で見つめる。")], {})
    .findings.filter(f => f.title.includes("時間帯")).length === 0);
check("夜叉の面は時間帯ドリフトにならない",
  analyzePrompts(HEADER, [cut("夜叉の面を壁に掛ける。")], {})
    .findings.length === 0);

/* ---------- Yunokizaki手直し版（2026-12-30）からの取り込み ---------- */
check("照明宣言の値が時間帯を覆わない場合は免罪しない",
  analyzePrompts(HEADER, [cut("真昼の路地。", "照明：ろうそくの明かり（回想）")], {})
    .findings.some(f => f.title.includes("時間帯")));
check("髪色の値を宣言すれば免罪される",
  analyzePrompts(HEADER, [cut("金髪の少女。", "回想では金髪")], {})
    .findings.length === 0);
check("目的語のない持ち替えは認める",
  analyzePrompts(HEADER, [
    cut("左手に封筒を持つ。"), cut("持ち替えて、右手に封筒を持つ。")], {})
    .findings.length === 0);
check("「左手で握る」→「右手に構える」を検出",
  analyzePrompts(HEADER, [
    cut("左手で短剣を握る。"), cut("右手に短剣を構える。")], {})
    .findings.some(f => f.title.includes("左右遷移")));

/* ---------- 持ち替え判定の穴（再レビュー2026-12-30） ---------- */
const handSwitch = second => analyzePrompts(HEADER, [
  cut("左手に封筒を持つ。"), cut(second)], {})
  .findings.some(f => f.title.includes("左右遷移"));
check("持ち替えずは遷移として数えない",
  handSwitch("封筒を持ち替えず、右手に封筒を持つ。"));
check("同じ文の別の物の持ち替えは免罪しない（見つめ）",
  handSwitch("封筒を見つめ、剣を持ち替える。封筒を右手に持つ。"));
check("同じ文の別の物の持ち替えは免罪しない（持ち）",
  handSwitch("右手に封筒を持ち、剣を持ち替える。"));
check("封筒と剣を両方持ち替えれば免罪する",
  !handSwitch("封筒と剣を右手に持ち替えて持つ。"));
check("暁子の人名は朝と読まない",
  analyzePrompts(HEADER, [cut("暁子が微笑む。")], {}).findings.length === 0);

/* ---------- 重大レビュー（2026-12-30深夜）由来の回帰 ---------- */
check("空欄カットがあってもShot番号はずれない",
  analyzePrompts(HEADER, [cut("左手に封筒を持つ。"), cut(""),
    cut("右手に封筒を持つ。")], {})
    .findings.some(f => f.shot_id === "S03" && f.title.includes("左右遷移")));
check("結合出力は空欄を飛ばし番号を保つ",
  composePrompts(HEADER, [cut("歩く。"), cut(""), cut("振り返る。")])
    .includes("--- Shot 3 ---"));
check("照明：街灯なしは再掲でなく衝突",
  analyzePrompts(HEADER, [cut("照明：街灯なし")], {})
    .findings.some(f => f.title.includes("衝突")));
check("黒髪ではないは再掲でなく衝突",
  analyzePrompts(HEADER, [cut("キャラクター：黒髪ではない")], {})
    .findings.some(f => f.title.includes("衝突")));
check("文中の「意図的差異はなし」で行が消えない",
  analyzePrompts(HEADER, [cut("金髪の少女。意図的差異はなし")], {})
    .findings.some(f => f.title.includes("髪色"))
  && composePrompts(HEADER, [cut("金髪の少女。意図的差異はなし")])
    .includes("金髪の少女"));
check("行頭の宣言書式は引き続き有効",
  analyzePrompts(HEADER, [cut("【意図的差異】照明：真昼の直射日光\n真昼の路地。")], {})
    .findings.length === 0);
check("値宣言は結合出力でヘッダー語を置き換える",
  (() => { const out = composePrompts(HEADER,
      [cut("金髪の少女が微笑む。", "回想では金髪")]);
    return out.includes("短い金髪ボウルカット") && !out.includes("黒髪"); })());
check("今朝子供たちは朝と読む（人名除外の誤爆なし）",
  analyzePrompts(HEADER, [cut("今朝子供たちが走る。")], {})
    .findings.some(f => f.title.includes("時間帯")));
check("朝美しい光は朝と読む",
  analyzePrompts(HEADER, [cut("朝美しい光が差す。")], {})
    .findings.some(f => f.title.includes("時間帯")));
check("持ち替えていないは免罪しない",
  handSwitch("封筒を持ち替えていない。右手に封筒を持つ。"));
check("持ち替えはしないは免罪しない",
  handSwitch("封筒の持ち替えはしない。右手に封筒を持つ。"));
check("持ち替えようとしてやめるは免罪しない",
  handSwitch("封筒を持ち替えようとしてやめる。右手に封筒を持つ。"));
check("短剣の持ち替えで剣は免罪されない",
  analyzePrompts(HEADER, [cut("左手に剣を持つ。"),
    cut("短剣を持ち替える。右手に剣を持つ。")], {})
    .findings.some(f => f.title.includes("左右遷移")));
check("持ちかえても遷移として認める",
  !handSwitch("封筒を右手に持ちかえて持つ。"));
check("持ち換えも遷移として認める",
  !handSwitch("封筒を右手に持ち換えて持つ。"));
for (const [label, text] of [
  ["王朝絵巻", "王朝絵巻を広げる。"], ["朝臣", "朝臣が並ぶ。"],
  ["晴れ着", "晴れ着で歩く。"], ["雪のように白い肌", "雪のように白い肌。"],
  ["霧島", "霧島を眺める。"]])
  check(`${label}は誤検出しない`,
    analyzePrompts(HEADER, [cut(text)], {}).findings.length === 0);
check("真剣な表情は「剣なし」違反でない",
  analyzePrompts(HEADER + "\n剣：なし", [cut("真剣な表情で見つめる。")], {})
    .findings.length === 0);
check("旗を持たずは「旗なし」違反でない",
  analyzePrompts(JEANNE_HEADER, [cut("旗を持たずに進む。")], {})
    .findings.length === 0);
check("旗はないは「旗なし」違反でない",
  analyzePrompts(JEANNE_HEADER, [cut("旗はない。祭壇へ進む。")], {})
    .findings.length === 0);
check("AとBの封筒は同じ物の移動とみなさない",
  analyzePrompts(HEADER, [cut("Aの左手の封筒が見える。"),
    cut("Bの右手の封筒が見える。")], {})
    .findings.filter(f => f.title.includes("左右遷移")).length === 0);
check("右手の封筒の形も左右遷移として検出",
  handSwitch("右手の封筒を掲げる。"));
check("右手には封筒があるも検出",
  handSwitch("右手には封筒がある。"));
check("自由文ドリフトは参考として中まで",
  analyzePrompts(HEADER, [cut("金髪の少女。")], {})
    .findings.every(f => f.level !== "高"));

/* ---------- 結合出力 ---------- */
const composedFixed = composePrompts(HEADER, [
  cut("歩く。"),
  cut("回想。照明：真昼の直射日光", "照明：真昼の直射日光（回想）"),
]);
const shot2 = composedFixed.split("--- Shot 2 ---")[1];
check("意図的差異はヘッダー行を置き換える",
  shot2.includes("照明：真昼の直射日光") && !shot2.includes("街灯"));
const composedConflict = composePrompts(HEADER, [cut("照明：真昼の直射日光\n歩く。")]);
check("未宣言の衝突行を黙って落とさない",
  composedConflict.includes("要確認") && composedConflict.includes("真昼の直射日光"));
const composedRestate = composePrompts(HEADER, [cut("照明：夕暮れ、街灯の暖かい光\n歩く。")]);
check("再掲行は結合で吸収される",
  composedRestate.split("照明：").length === 2);

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
