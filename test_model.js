/* 共通データモデルの往復変換テスト。実行: node test_model.js */
"use strict";
const fs = require("fs");
const path = require("path");
const M = require("./model/model.js");

let passed = 0, failed = 0;
function check(name, cond){
  if (cond){ passed++; }
  else { failed++; console.log("FAIL:", name); }
}
const HEADER = [
  "キャラクター：短い黒髪ボウルカット、鎖帷子",
  "場所：教会",
  "時間帯：朝",
  "照明：窓光",
  "旗：今回はなし",
].join("\n");
const CUTS = [
  {prompt: "扉を開けて入る。", overrides: ""},
  {prompt: "回想。真昼の光。", overrides: "照明：真昼の直射日光（回想）"},
];

/* プロンプト入出力の往復 */
const model = M.promptInputToModel(HEADER, CUTS, "CHURCH_01");
check("モデル検証を通る", M.validateModel(model).length === 0);
check("absent_itemsに旗が入る", model.header.absent_items.includes("旗"));
check("environmentがヘッダーから拾える",
  model.environment.location === "教会" && model.environment.time_of_day === "朝");
const back = M.modelToPromptInput(model);
check("ヘッダーが往復する", back.header === HEADER);
check("カットが往復する",
  JSON.stringify(back.cuts) === JSON.stringify(CUTS));

/* 状態遷移シーンの往復（既存サンプル） */
for (const name of ["broken-scene.json", "fixed-scene.json"]){
  const scene = JSON.parse(fs.readFileSync(
    path.join(__dirname, "examples", name), "utf8"));
  const m = M.stateSceneToModel(scene);
  check(`${name} がモデル検証を通る`, M.validateModel(m).length === 0);
  const restored = M.modelToStateScene(m);
  check(`${name} のショット数が保たれる`,
    restored.shots.length === scene.shots.length);
  check(`${name} のwearsが保たれる`,
    JSON.stringify(restored.shots.map(s =>
      Object.values(s.state_snapshot).map(st => st.wears)))
    === JSON.stringify(scene.shots.map(s =>
      Object.values(s.state_snapshot).map(st => st.wears))));
  check(`${name} のhandsが保たれる`,
    JSON.stringify(restored.shots.map(s =>
      Object.values(s.state_snapshot).map(st => st.hands)))
    === JSON.stringify(scene.shots.map(s =>
      Object.values(s.state_snapshot).map(st => st.hands))));
}

/* 空間・物理・来歴フィールドが往復で失われない */
const rich = M.stateSceneToModel({
  scene_id: "X", environment: {location: "教会", time_of_day: "朝", lighting: "窓光"},
  axes: [{id: "ax1", between: ["jeanne", "priest"], camera_side: "south"}],
  shots: [{shot_id: "S01", summary: "入る",
    camera: {axis_id: "ax1", side: "south", scale: "medium"},
    state_snapshot: {jeanne: {wears: ["鎖帷子"],
      hands: {left: null, right: "剣"}, posture: "standing",
      screen_position: {x: "left", y: "center"},
      gaze: {target: "priest", direction: "right"}}},
    state_changes: [], known_facts_added: [],
    provenance: {"jeanne.hands.right": {value: "剣",
      source_text: "右手に剣を構える", confidence: 0.92,
      status: "proposed", extractor: "test"}}}],
});
check("軸が保たれる", rich.axes[0].id === "ax1");
check("カメラが保たれる", rich.shots[0].camera.side === "south");
check("姿勢・画面位置・視線が保たれる",
  rich.shots[0].state_snapshot.jeanne.posture === "standing"
  && rich.shots[0].state_snapshot.jeanne.screen_position.x === "left"
  && rich.shots[0].state_snapshot.jeanne.gaze.direction === "right");
check("来歴が保たれる",
  rich.shots[0].provenance["jeanne.hands.right"].confidence === 0.92);
check("wearsにconditionが付く",
  rich.shots[0].state_snapshot.jeanne.wears[0].condition.wet === 0);
const richBack = M.modelToStateScene(rich);
check("状態遷移へ戻してもカメラと来歴が残る",
  richBack.shots[0].camera.side === "south"
  && richBack.shots[0].provenance["jeanne.hands.right"].status === "proposed");

/* 検証の異常系 */
check("重複shot_idを検出",
  M.validateModel({scene_id: "X", environment: {},
    shots: [{shot_id: "S01"}, {shot_id: "S01"}]}).length > 0);
check("不正なprovenance statusを検出",
  M.validateModel({scene_id: "X", environment: {}, shots: [{shot_id: "S01",
    provenance: {"a.b": {status: "maybe"}}}]}).length > 0);
check("確信度の範囲外を検出",
  M.validateModel({scene_id: "X", environment: {}, shots: [{shot_id: "S01",
    provenance: {"a.b": {confidence: 1.5}}}]}).length > 0);
check("null状態は許容",
  M.validateModel({scene_id: "X", environment: {}, shots: [{shot_id: "S01",
    state_snapshot: {A: null}}]}).length === 0);

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
