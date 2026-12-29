/* 物理状態・パイプライン（優先度3〜6）のテスト。
 * 実行: node test_pipeline.js */
"use strict";
const fs = require("fs");
const path = require("path");
const {checkPhysical} = require("./model/physical.js");
const P = require("./model/pipeline.js");

let passed = 0, failed = 0;
function check(name, cond){
  if (cond){ passed++; }
  else { failed++; console.log("FAIL:", name); }
}
const shot = (id, snap, extra = {}) => Object.assign(
  {shot_id: id, state_snapshot: snap, state_changes: []}, extra);
const model = shots => ({scene_id: "X", shots});

/* --- 3. 物理状態：転倒フェーズ --- */
const fall = model([
  shot("S01", {jeanne: {posture: "standing"}}),
  shot("S02", {jeanne: {posture: "staggering"}}),
  shot("S03", {jeanne: {posture: "falling"}}),
  shot("S04", {jeanne: {posture: "kneeling"}}),
  shot("S05", {jeanne: {posture: "rising"}}),
  shot("S06", {jeanne: {posture: "standing"}}),
]);
check("転倒の一連フェーズは検出なし", checkPhysical(fall).length === 0);

const jump = model([
  shot("S01", {jeanne: {posture: "standing"}}),
  shot("S02", {jeanne: {posture: "kneeling"}}),
]);
check("standing→kneelingの飛躍を検出",
  checkPhysical(jump).some(f => f.rule === "posture_jump"));

const wet = model([
  shot("S01", {jeanne: {wears: [{item: "前垂れ",
    condition: {wet: 2, dirty: 1, damage: 0}}]}}),
  shot("S02", {jeanne: {wears: [{item: "前垂れ",
    condition: {wet: 0, dirty: 1, damage: 0}}]}}),
]);
check("乾く描写なしの濡れ巻き戻りを検出",
  checkPhysical(wet).some(f => f.rule === "condition_rewind"));

const dried = model([
  shot("S01", {jeanne: {wears: [{item: "前垂れ",
    condition: {wet: 2, dirty: 0, damage: 0}}]}}),
  shot("S02", {jeanne: {wears: [{item: "前垂れ",
    condition: {wet: 0, dirty: 0, damage: 0}}]}},
    {prompt: "暖炉のそばで前垂れを乾かした。"}),
]);
check("乾かす描写があれば咎めない", checkPhysical(dried).length === 0);

const injury = model([
  shot("S01", {jeanne: {injuries: ["左腕の切り傷"]}}),
  shot("S02", {jeanne: {injuries: []}}),
]);
check("治療なしの負傷消失を検出",
  checkPhysical(injury).some(f => f.rule === "injury_vanish"));

/* --- 4. スナップショット継承 --- */
const inheritIn = model([
  shot("S01", {jeanne: {posture: "standing", wears: ["鎖帷子"]}}),
  shot("S02", {}),
  shot("S03", {jeanne: {posture: "kneeling"}}),
]);
const inherited = P.inheritSnapshots(inheritIn);
check("空カットへ前カット状態が継承される",
  inherited.shots[1].state_snapshot.jeanne.posture === "standing");
check("明示された値は上書きされない",
  inherited.shots[2].state_snapshot.jeanne.posture === "kneeling");
check("継承は来歴に残る",
  inherited.shots[1].provenance["jeanne.posture"].extractor === "inherit");

/* フィールド単位の継承：姿勢だけ明示したら衣装は継承される */
const partial = P.inheritSnapshots(model([
  shot("S01", {jeanne: {posture: "standing", wears: ["鎖帷子"],
    screen_position: {x: "left"}}}),
  shot("S02", {jeanne: {posture: "kneeling"}}),
]));
check("部分更新でも未指定フィールドが継承される",
  partial.shots[1].state_snapshot.jeanne.wears[0] === "鎖帷子"
  && partial.shots[1].state_snapshot.jeanne.screen_position.x === "left"
  && partial.shots[1].state_snapshot.jeanne.posture === "kneeling");

/* 退場の明示 */
const exited = P.inheritSnapshots(model([
  shot("S01", {jeanne: {posture: "standing"},
    priest: {posture: "standing"}}),
  Object.assign(shot("S02", {}), {exits: ["priest"]}),
  shot("S03", {}),
]));
check("exitsの人物は継承されず退場が続く",
  !("priest" in exited.shots[1].state_snapshot)
  && !("priest" in exited.shots[2].state_snapshot)
  && "jeanne" in exited.shots[2].state_snapshot);
check("差分列挙が姿勢変化を拾う",
  P.stateDiff(inheritIn.shots[0].state_snapshot,
    inheritIn.shots[2].state_snapshot)
    .some(d => d.field === "posture"));

/* --- 5. 絵コンテ取り込み（実ファイル） --- */
const storyboardPath = path.join(__dirname, "..", "..", "jeanne-church",
  "storyboard.md");
if (fs.existsSync(storyboardPath)){
  const parsed = P.parseStoryboard(
    fs.readFileSync(storyboardPath, "utf8"), "CHURCH_01");
  check("絵コンテから5カット取り込める", parsed.shots.length === 5);
  check("前提の旗なしがabsent_itemsに入る",
    parsed.header.absent_items.includes("旗"));
  check("CUT見出しがsummaryに入る",
    parsed.shots[0].summary.includes("扉"));
} else {
  const parsed = P.parseStoryboard([
    "# テスト絵コンテ", "",
    "- キャラクター：黒髪", "- 旗：今回はなし", "",
    "### CUT 1 扉", "扉が開く。", "",
    "### CUT 2 入る", "中へ入る。",
  ].join("\n"));
  check("絵コンテから2カット取り込める", parsed.shots.length === 2);
  check("前提の旗なしがabsent_itemsに入る",
    parsed.header.absent_items.includes("旗"));
}

/* --- 6. 生成AI連携 --- */
const genModel = {
  scene_id: "X",
  header: {directives: [{key: "キャラクター", value: "短い黒髪"}],
           absent_items: []},
  shots: [Object.assign(shot("S01", {jeanne: {
      posture: "kneeling", screen_position: {x: "left"},
      wears: [{item: "前垂れ", condition: {wet: 1, dirty: 0, damage: 0}}]}}),
    {prompt: "祭壇前で祈る。",
     provenance: {"jeanne.posture": {status: "proposed", confidence: 0.6}}})],
};
const gen = P.buildGenerationPrompts(genModel);
check("proposedの姿勢は生成プロンプトに入らない",
  !gen.prompts[0].prompt.includes("姿勢:kneeling"));
check("手動入力（来歴なし）は反映されmanualに報告される",
  gen.prompts[0].prompt.includes("前垂れ（濡れている）")
  && gen.manual.length > 0);
check("未承認の抽出が報告される",
  gen.unapproved.some(u => u.path === "jeanne.posture"
    && u.status === "proposed"));

/* approved / rejected と overrides の置き換え */
const genModel2 = {
  scene_id: "X",
  header: {directives: [{key: "照明", value: "街灯"},
    {key: "キャラクター", value: "短い黒髪"}], absent_items: []},
  shots: [Object.assign(shot("S01", {jeanne: {
      posture: "kneeling", screen_position: {x: "left"}}}),
    {prompt: "祈る。",
     overrides: [{key: "照明", value: "ろうそく"}],
     provenance: {"jeanne.posture": {status: "approved"},
                  "jeanne.screen_position": {status: "rejected"}}})],
};
const gen2 = P.buildGenerationPrompts(genModel2);
check("approvedは反映されrejectedは反映されない",
  gen2.prompts[0].prompt.includes("姿勢:kneeling")
  && !gen2.prompts[0].prompt.includes("画面位置"));
check("overridesはヘッダー行を置き換え重複しない",
  gen2.prompts[0].prompt.includes("照明：ろうそく")
  && !gen2.prompts[0].prompt.includes("照明：街灯")
  && (gen2.prompts[0].prompt.match(/照明：/g) || []).length === 1);

const postBad = P.checkGenerated(genModel, [
  {shot_id: "S01", state_snapshot: {jeanne: {
    posture: "standing", screen_position: {x: "right"}}}}]);
check("生成後の状態不一致を検出", postBad.length === 2);
const postMissing = P.checkGenerated(genModel, [
  {shot_id: "S01", state_snapshot: {}}]);
check("生成結果の人物欠落を検出",
  postMissing.some(f => f.rule === "generated_missing_actor"));

/* レポート出力 */
const report = P.buildReport(genModel2,
  [{level: "中", shot_id: "S01", rule: "x", title: "テスト指摘",
    evidence: "根拠", suggestion: "直す"}], gen2);
check("レポートにCUT別指摘と生成プロンプトが入る",
  report.includes("## S01") && report.includes("テスト指摘")
  && report.includes("照明：ろうそく")
  && report.includes("検出なしは継続性の保証ではない"));

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
