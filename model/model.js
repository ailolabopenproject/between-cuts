/* Continuity Checker 共通データモデル（DESIGN.md A節）
 *
 * 3系統（プロンプトMVP／AI抽出state-mvp／CLI状態遷移）の中心モデルと、
 * 各系統の入出力との変換アダプタ。ブラウザとNodeの両方で使える。
 *
 * モデル: {scene_id, header:{directives, absent_items}, environment,
 *          characters:[{id,name}], axes:[], shots:[{shot_id, prompt,
 *          overrides, camera, state_snapshot, state_changes, dialogue,
 *          known_facts_added, provenance}]}
 */
"use strict";

const MODEL_VERSION = 1;

function parseDirectiveLines(text){
  const out = [];
  for (const raw of String(text || "").split("\n")){
    const line = raw.replace(/^[\s\-*・]+/, "").trim();
    const m = line.match(/^([^:：=]{1,20})[:：=]\s*(.+)$/);
    if (m) out.push({key: m[1].trim(), value: m[2].trim()});
  }
  return out;
}

const GENERIC_KEYS = new Set(
  ["照明","時間帯","スタイル","キャラクター","場所","天気","色調"]);
function absentItemsFromDirectives(directives){
  return directives
    .filter(d => /なし|持たない|入れない|禁止/.test(d.value)
      && !GENERIC_KEYS.has(d.key))
    .map(d => d.key);
}

function emptyModel(sceneId){
  return {
    model_version: MODEL_VERSION,
    scene_id: sceneId || "SCENE_01",
    header: {directives: [], absent_items: []},
    environment: {location: "", time_of_day: "", lighting: ""},
    characters: [],
    axes: [],
    shots: [],
  };
}

/* --- プロンプトMVP入出力 <-> モデル --- */
function promptInputToModel(headerText, cuts, sceneId){
  const model = emptyModel(sceneId);
  model.header.directives = parseDirectiveLines(headerText);
  model.header.absent_items =
    absentItemsFromDirectives(model.header.directives);
  const env = {};
  for (const d of model.header.directives){
    if (d.key === "場所") env.location = d.value;
    if (d.key === "時間帯") env.time_of_day = d.value;
    if (d.key === "照明") env.lighting = d.value;
  }
  Object.assign(model.environment, env);
  model.shots = (cuts || []).map((cut, i) => ({
    shot_id: "S" + String(i + 1).padStart(2, "0"),
    prompt: cut.prompt || "",
    overrides: parseDirectiveLines(cut.overrides || ""),
    overrides_text: cut.overrides || "",
    camera: null,
    state_snapshot: {},
    state_changes: [],
    dialogue: [],
    known_facts_added: [],
    provenance: {},
  }));
  return model;
}

function modelToPromptInput(model){
  const header = (model.header.directives || [])
    .map(d => `${d.key}：${d.value}`).join("\n");
  const cuts = (model.shots || []).map(shot => ({
    prompt: shot.prompt || "",
    overrides: shot.overrides_text != null ? shot.overrides_text
      : (shot.overrides || []).map(o => `${o.key}：${o.value}`).join("\n"),
  }));
  return {header, cuts};
}

/* --- 状態遷移シーンJSON（CLI/state-mvp）<-> モデル ---
 * wears は状態遷移側では文字列配列、モデル側では
 * [{item, condition:{wet,dirty,damage}}]。変換で状態を失わない。 */
function wearsToModel(wears){
  return (wears || []).map(w => typeof w === "string"
    ? {item: w, condition: {wet: 0, dirty: 0, damage: 0}}
    : {item: w.item,
       condition: Object.assign({wet: 0, dirty: 0, damage: 0}, w.condition)});
}
function wearsToState(wears){
  return (wears || []).map(w => typeof w === "string" ? w : w.item);
}
function snapshotToModel(snap){
  const out = {};
  for (const [actor, raw] of Object.entries(snap || {})){
    const state = raw || {};
    out[actor] = Object.assign({}, state, {wears: wearsToModel(state.wears)});
  }
  return out;
}
function snapshotToState(snap){
  const out = {};
  for (const [actor, raw] of Object.entries(snap || {})){
    const state = raw || {};
    out[actor] = Object.assign({}, state, {wears: wearsToState(state.wears)});
  }
  return out;
}

function stateSceneToModel(scene){
  const model = emptyModel(scene.scene_id);
  model.environment = Object.assign({}, scene.environment);
  if (scene.continuity_mode) model.continuity_mode = scene.continuity_mode;
  const names = new Set();
  model.shots = (scene.shots || []).map(shot => {
    for (const actor of Object.keys(shot.state_snapshot || {}))
      names.add(actor);
    return {
      shot_id: shot.shot_id,
      summary: shot.summary || "",
      prompt: shot.prompt || "",
      overrides: shot.overrides || [],
      overrides_text: shot.overrides_text || "",
      camera: shot.camera || null,
      environment_override: shot.environment_override || null,
      state_snapshot: snapshotToModel(shot.state_snapshot),
      state_changes: shot.state_changes || [],
      dialogue: shot.dialogue || [],
      known_facts_added: shot.known_facts_added || [],
      continuity_allow: shot.continuity_allow || [],
      provenance: shot.provenance || {},
    };
  });
  model.characters = [...names].map(name => ({id: name, name}));
  if (scene.header) model.header = scene.header;
  if (scene.axes) model.axes = scene.axes;
  return model;
}

function modelToStateScene(model){
  const scene = {
    scene_id: model.scene_id,
    environment: Object.assign({}, model.environment),
    shots: (model.shots || []).map(shot => {
      const out = {
        shot_id: shot.shot_id,
        summary: shot.summary || shot.prompt || "",
        state_snapshot: snapshotToState(shot.state_snapshot),
        state_changes: shot.state_changes || [],
        known_facts_added: shot.known_facts_added || [],
      };
      if (shot.prompt) out.prompt = shot.prompt;
      if (shot.camera) out.camera = shot.camera;
      if (shot.environment_override)
        out.environment_override = shot.environment_override;
      if (shot.dialogue && shot.dialogue.length) out.dialogue = shot.dialogue;
      if (shot.continuity_allow && shot.continuity_allow.length)
        out.continuity_allow = shot.continuity_allow;
      if (shot.provenance && Object.keys(shot.provenance).length)
        out.provenance = shot.provenance;
      return out;
    }),
  };
  if (model.continuity_mode) scene.continuity_mode = model.continuity_mode;
  if (model.header && model.header.directives.length) scene.header = model.header;
  if (model.axes && model.axes.length) scene.axes = model.axes;
  return scene;
}

/* --- 検証（形の検査。意味の検査は各チェッカーの仕事） --- */
function validateModel(model){
  const errors = [];
  if (!model || typeof model !== "object" || Array.isArray(model))
    return ["トップレベルはオブジェクトである必要があります"];
  if (typeof model.scene_id !== "string" || !model.scene_id)
    errors.push("scene_id は文字列である必要があります");
  if (!model.environment || typeof model.environment !== "object")
    errors.push("environment はオブジェクトである必要があります");
  if (!Array.isArray(model.shots) || !model.shots.length)
    errors.push("shots は1件以上の配列である必要があります");
  const seen = new Set();
  (model.shots || []).forEach((shot, i) => {
    if (!shot || typeof shot !== "object"){
      errors.push(`shots[${i}] はオブジェクトである必要があります`);
      return;
    }
    if (typeof shot.shot_id !== "string" || !shot.shot_id)
      errors.push(`shots[${i}].shot_id は文字列である必要があります`);
    else if (seen.has(shot.shot_id))
      errors.push(`shot_id '${shot.shot_id}' が重複しています`);
    seen.add(shot.shot_id);
    if (shot.state_snapshot != null
        && (typeof shot.state_snapshot !== "object"
            || Array.isArray(shot.state_snapshot)))
      errors.push(`${shot.shot_id}: state_snapshot はオブジェクトである必要があります`);
    for (const [actor, state] of Object.entries(shot.state_snapshot || {})){
      if (state == null) continue;
      if (typeof state !== "object"){
        errors.push(`${shot.shot_id}: ${actor} の state はオブジェクトである必要があります`);
        continue;
      }
      if (state.wears != null && !Array.isArray(state.wears))
        errors.push(`${shot.shot_id}: ${actor}.wears は配列である必要があります`);
      if (state.hands != null && typeof state.hands !== "object")
        errors.push(`${shot.shot_id}: ${actor}.hands はオブジェクトである必要があります`);
    }
    for (const [path, p] of Object.entries(shot.provenance || {})){
      if (p && p.status
          && !["proposed","approved","edited","rejected"].includes(p.status))
        errors.push(`${shot.shot_id}: provenance.${path}.status が不正です`);
      if (p && p.confidence != null
          && (typeof p.confidence !== "number"
              || p.confidence < 0 || p.confidence > 1))
        errors.push(`${shot.shot_id}: provenance.${path}.confidence は0〜1である必要があります`);
    }
  });
  for (const axis of model.axes || []){
    if (!axis.id || !Array.isArray(axis.between) || axis.between.length !== 2)
      errors.push("axes の各要素には id と2要素の between が必要です");
  }
  return errors;
}

const api = {
  MODEL_VERSION, emptyModel, parseDirectiveLines,
  promptInputToModel, modelToPromptInput,
  stateSceneToModel, modelToStateScene, validateModel,
};
if (typeof module !== "undefined" && module.exports) module.exports = api;
if (typeof window !== "undefined") window.ContinuityModel = api;
