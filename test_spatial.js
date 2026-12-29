/* 空間・カメラ連続性のテスト。実行: node test_spatial.js */
"use strict";
const {checkSpatial} = require("./model/spatial.js");

let passed = 0, failed = 0;
function check(name, cond){
  if (cond){ passed++; }
  else { failed++; console.log("FAIL:", name); }
}
function model(shots){
  return {
    scene_id: "X",
    environment: {location: "教会", time_of_day: "朝", lighting: "窓光"},
    characters: [{id: "jeanne", name: "ジャンヌ"},
                 {id: "priest", name: "司祭"}],
    axes: [{id: "ax1", between: ["jeanne", "priest"], camera_side: "south"}],
    shots,
  };
}
const shot = (id, camera, snap, extra = {}) => Object.assign(
  {shot_id: id, camera, state_snapshot: snap, state_changes: []}, extra);
const rules = m => checkSpatial(m).map(f => f.rule);

/* CUT1 左にジャンヌ、CUT2 相手視点、CUT3 再びジャンヌ（軸を守る） */
const clean = model([
  shot("S01", {axis_id: "ax1", side: "south"}, {
    jeanne: {screen_position: {x: "left", y: "center"},
             gaze: {target: "priest", direction: "right"}},
    priest: {screen_position: {x: "right", y: "center"},
             gaze: {target: "jeanne", direction: "left"}}}),
  shot("S02", {axis_id: "ax1", side: "south"}, {
    priest: {screen_position: {x: "right", y: "center"}}}),
  shot("S03", {axis_id: "ax1", side: "south"}, {
    jeanne: {screen_position: {x: "left", y: "center"}}}),
]);
check("軸を守る3カットは検出なし", checkSpatial(clean).length === 0);

/* 180度ルール違反 */
const crossed = model([
  shot("S01", {axis_id: "ax1", side: "south"}, {}),
  shot("S02", {axis_id: "ax1", side: "north"}, {}),
]);
check("基準側と反対から撮ると軸越えを検出",
  rules(crossed).includes("axis_crossing"));

const crossedDescribed = model([
  shot("S01", {axis_id: "ax1", side: "south"}, {}),
  shot("S02", {axis_id: "ax1", side: "north", movement: "orbit"}, {}),
]);
check("回り込み描写があれば軸越えを咎めない",
  checkSpatial(crossedDescribed).length === 0);

const crossedEvent = model([
  shot("S01", {axis_id: "ax1", side: "south"}, {}),
  shot("S02", {axis_id: "ax1", side: "north"}, {},
    {state_changes: [{type: "axis_cross"}]}),
]);
check("axis_crossイベントがあれば咎めない",
  checkSpatial(crossedEvent).length === 0);

/* 画面位置の反転 */
const flipped = model([
  shot("S01", {axis_id: "ax1", side: "south"},
    {jeanne: {screen_position: {x: "left"}}}),
  shot("S02", {axis_id: "ax1", side: "south"},
    {jeanne: {screen_position: {x: "right"}}}),
]);
check("同じカメラ側で画面位置が反転すると検出",
  rules(flipped).includes("screen_position_flip"));

const flippedMoved = model([
  shot("S01", {axis_id: "ax1", side: "south"},
    {jeanne: {screen_position: {x: "left"}}}),
  shot("S02", {axis_id: "ax1", side: "south"},
    {jeanne: {screen_position: {x: "right"}}},
    {prompt: "祭壇の前を移動して反対側へ回る。"}),
]);
check("移動描写があれば画面位置の反転を咎めない",
  checkSpatial(flippedMoved).length === 0);

const centerOk = model([
  shot("S01", {axis_id: "ax1", side: "south"},
    {jeanne: {screen_position: {x: "left"}}}),
  shot("S02", {axis_id: "ax1", side: "south"},
    {jeanne: {screen_position: {x: "center"}}}),
]);
check("中央への移動は反転とみなさない",
  checkSpatial(centerOk).length === 0);

/* 視線の不整合 */
const gazeBad = model([
  shot("S01", {axis_id: "ax1", side: "south"}, {
    jeanne: {screen_position: {x: "left"},
             gaze: {target: "priest", direction: "left"}},
    priest: {screen_position: {x: "right"}}}),
]);
check("相手と逆向きの視線を検出", rules(gazeBad).includes("gaze_mismatch"));

/* 相対位置の変化 */
const relationBad = model([
  shot("S01", {axis_id: "ax1", side: "south"}, {
    jeanne: {world_position: {relative_to: "priest", relation: "facing"}}}),
  shot("S02", {axis_id: "ax1", side: "south"}, {
    jeanne: {world_position: {relative_to: "priest", relation: "beside"}}}),
]);
check("移動なしの相対位置変化を検出",
  rules(relationBad).includes("relation_change"));

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
