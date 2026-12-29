/* 空間・カメラ連続性の判定（DESIGN.md B節）
 *
 * 共通モデルの axes / camera / screen_position / gaze / world_position を
 * 構造化入力として受け取り、180度ルール・画面位置の反転・視線の整合・
 * 相対位置の変化を検査する。自由文からの推定はしない（構造化＋承認が正）。
 */
"use strict";

const MOVE_EVENT_TYPES = new Set(
  ["axis_cross", "camera_move", "character_move", "move"]);
const MOVE_WORDS = ["回り込", "軸を越え", "軸をまた", "移動して", "歩いて回"];

function hasMoveEvent(shot){
  for (const c of shot.state_changes || []){
    if (c && typeof c === "object" && MOVE_EVENT_TYPES.has(c.type)) return true;
    if (typeof c === "string" && MOVE_WORDS.some(w => c.includes(w))) return true;
  }
  const text = (shot.prompt || "") + " " + (shot.summary || "");
  if (MOVE_WORDS.some(w => text.includes(w))) return true;
  const movement = (shot.camera && shot.camera.movement) || "";
  return /cross|orbit|arc|回り込/.test(movement);
}

function checkSpatial(model){
  const findings = [];
  const axes = {};
  for (const axis of model.axes || []) axes[axis.id] = axis;
  const add = (level, shot, rule, title, evidence, suggestion) =>
    findings.push({level, shot_id: shot.shot_id, rule, title,
      evidence, suggestion});

  const lastScreen = {};   // actor -> {x, shot_id, side}
  const lastRelation = {}; // actor -> {relation, relative_to, shot_id}
  let prevCamera = null;   // {axis_id, side, shot_id}

  for (const shot of model.shots || []){
    const camera = shot.camera || null;
    const snap = shot.state_snapshot || {};

    /* --- Camera Axis（180度ルール） --- */
    if (camera && camera.axis_id && camera.side){
      const axis = axes[camera.axis_id];
      if (axis && axis.camera_side && camera.side !== axis.camera_side
          && !hasMoveEvent(shot)){
        add("高", shot, "axis_crossing", "イマジナリーライン越え（180度ルール）",
          `軸「${camera.axis_id}」の基準カメラ側は「${axis.camera_side}」だが、`
          + `${shot.shot_id}は「${camera.side}」から撮っており、`
          + "軸を越える描写（カメラの回り込み・人物の移動）がない。",
          "カメラ側を基準に合わせるか、回り込む描写を入れて軸越えを明示する。");
      } else if (prevCamera && prevCamera.axis_id === camera.axis_id
          && prevCamera.side !== camera.side && !hasMoveEvent(shot)){
        add("高", shot, "axis_crossing", "イマジナリーライン越え（180度ルール）",
          `${prevCamera.shot_id}は軸「${camera.axis_id}」の「${prevCamera.side}」側、`
          + `${shot.shot_id}は「${camera.side}」側から撮っており、`
          + "軸を越える描写がない。",
          "カメラ側をそろえるか、回り込む描写を入れて軸越えを明示する。");
      }
      prevCamera = {axis_id: camera.axis_id, side: camera.side,
        shot_id: shot.shot_id};
    }

    for (const [actor, raw] of Object.entries(snap)){
      const state = raw || {};

      /* --- Screen Position（画面位置の反転） --- */
      const pos = state.screen_position;
      if (pos && (pos.x === "left" || pos.x === "right")){
        const seen = lastScreen[actor];
        const side = camera ? camera.side : null;
        if (seen && seen.x !== pos.x
            && (!side || !seen.side || side === seen.side)
            && !hasMoveEvent(shot)){
          add("中", shot, "screen_position_flip", "画面位置の反転",
            `${seen.shot_id}で ${actor} は画面${seen.x === "left" ? "左" : "右"}、`
            + `${shot.shot_id}では画面${pos.x === "left" ? "左" : "右"}にいる。`
            + "カメラ側は変わっておらず、移動の描写もない。",
            "画面位置をそろえるか、移動・軸越えの描写を入れる。");
        }
        lastScreen[actor] = {x: pos.x, shot_id: shot.shot_id, side};
      }

      /* --- Gaze Direction（視線と相手の画面位置） --- */
      const gaze = state.gaze;
      if (gaze && gaze.target && (gaze.direction === "left"
          || gaze.direction === "right")){
        const target = snap[gaze.target];
        const targetPos = target && target.screen_position;
        const myPos = state.screen_position;
        if (targetPos && myPos
            && (targetPos.x === "left" || targetPos.x === "right")
            && (myPos.x === "left" || myPos.x === "right")
            && targetPos.x !== myPos.x){
          const expected = targetPos.x === "right" ? "right" : "left";
          if (gaze.direction !== expected){
            add("中", shot, "gaze_mismatch", "視線方向の不整合",
              `${actor} は画面${myPos.x === "left" ? "左" : "右"}から`
              + `画面${targetPos.x === "left" ? "左" : "右"}の ${gaze.target} を`
              + `見るはずだが、視線は${gaze.direction === "left" ? "左" : "右"}向きになっている。`,
              "視線を相手のいる方向へ向けるか、画面位置を直す。");
          }
        }
      }

      /* --- Character Position（相対位置の変化） --- */
      const world = state.world_position;
      if (world && world.relation){
        const seen = lastRelation[actor];
        if (seen && seen.relative_to === world.relative_to
            && seen.relation !== world.relation && !hasMoveEvent(shot)){
          add("中", shot, "relation_change", "人物同士の相対位置の変化",
            `${seen.shot_id}で ${actor} は ${world.relative_to} と「${seen.relation}」`
            + `だったが、${shot.shot_id}では「${world.relation}」になっており、`
            + "移動の描写がない。",
            "移動の描写を入れるか、相対位置をそろえる。");
        }
        lastRelation[actor] = {relation: world.relation,
          relative_to: world.relative_to, shot_id: shot.shot_id};
      }
    }
  }
  return findings;
}

const api = {checkSpatial, hasMoveEvent};
if (typeof module !== "undefined" && module.exports) module.exports = api;
if (typeof window !== "undefined") window.ContinuitySpatial = api;
