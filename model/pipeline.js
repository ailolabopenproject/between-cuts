/* 制作パイプライン（DESIGN.md 優先度4〜6）
 *
 * 4. 状態スナップショット自動生成：前カットの状態を継承し、差分だけ編集する
 * 5. 絵コンテMarkdown取り込み：前提＋CUT見出し形式を共通モデルへ
 * 6. 生成AIとの連携：承認済み状態から生成プロンプトを組み立て、
 *    生成後の観測状態を期待状態と照合して再検査する
 */
"use strict";

const clone = v => JSON.parse(JSON.stringify(v));

/* --- 4. スナップショット継承 --- */
/* フィールド単位の差分継承：前カットの人物状態のうち、当カットで
 * 明示されていないフィールドだけを補う。明示された値は上書きしない。
 * 退場は shot.exits（人物IDの配列）で明示する。exits にある人物は
 * 継承せず、スナップショットからも外す（退場と記載漏れの区別）。
 * 補ったフィールドは provenance["人物.フィールド"] に inherited と残す。 */
function inheritSnapshots(model){
  const out = clone(model);
  let prev = {};
  for (const shot of out.shots || []){
    shot.state_snapshot = shot.state_snapshot || {};
    shot.provenance = shot.provenance || {};
    const exits = new Set(shot.exits || []);
    for (const actor of exits) delete shot.state_snapshot[actor];
    for (const [actor, prevState] of Object.entries(prev)){
      if (exits.has(actor)) continue;
      const current = shot.state_snapshot[actor] || {};
      for (const [field, value] of Object.entries(prevState || {})){
        if (!(field in current)){
          current[field] = clone(value);
          shot.provenance[`${actor}.${field}`] = {status: "proposed",
            source_text: "前カットから継承", extractor: "inherit"};
        }
      }
      shot.state_snapshot[actor] = current;
    }
    prev = shot.state_snapshot;
  }
  return out;
}

/* 差分だけの編集用：前カット状態との違いを列挙する */
function stateDiff(prevSnap, snap){
  const diffs = [];
  const actors = new Set([...Object.keys(prevSnap || {}),
    ...Object.keys(snap || {})]);
  for (const actor of actors){
    const a = (prevSnap || {})[actor], b = (snap || {})[actor];
    if (JSON.stringify(a) === JSON.stringify(b)) continue;
    if (!a) diffs.push({actor, kind: "enter"});
    else if (!b) diffs.push({actor, kind: "exit"});
    else {
      for (const key of new Set([...Object.keys(a), ...Object.keys(b)]))
        if (JSON.stringify(a[key]) !== JSON.stringify(b[key]))
          diffs.push({actor, kind: "change", field: key,
            from: a[key], to: b[key]});
    }
  }
  return diffs;
}

/* --- 5. 絵コンテMarkdown取り込み ---
 * 形式：# タイトル / 前提の箇条書き（- キー：値）/ ### CUT n 見出し＋本文。
 * 同じCUT番号の後続見出し（演出メモ等）は最初のカットを正とし、
 * notes として付ける。 */
function parseStoryboard(markdown, sceneId){
  const lines = String(markdown || "").split("\n");
  const headerLines = [];
  const cuts = [];
  const byNumber = {};
  let current = null;
  let inPremise = true;
  for (const line of lines){
    const cutMatch = line.match(/^#{2,4}\s*CUT\s*(\d+)\s*(.*)$/i);
    if (cutMatch){
      inPremise = false;
      const num = Number(cutMatch[1]);
      if (byNumber[num]){
        current = {noteFor: byNumber[num], lines: [line]};
      } else {
        current = {num, title: cutMatch[2].trim(), lines: []};
        byNumber[num] = current;
        cuts.push(current);
      }
      continue;
    }
    if (/^##\s/.test(line) && !/CUT/i.test(line)){
      if (current && !current.noteFor) current = null;
      if (/構成|カット/.test(line)) inPremise = false;
      continue;
    }
    if (current) current.lines.push(line);
    else if (inPremise && /^-\s/.test(line.trim()))
      headerLines.push(line.trim().replace(/^-\s*/, ""));
  }
  const directives = [];
  for (const line of headerLines){
    const m = line.match(/^([^:：]{1,20})[:：]\s*(.+)$/);
    if (m) directives.push({key: m[1].trim(), value: m[2].trim()});
  }
  const absent = directives
    .filter(d => /なし|持たない|入れない/.test(d.value)
      && !["照明","時間帯","スタイル","キャラクター","場所","天気","色調"]
        .includes(d.key))
    .map(d => d.key);
  const env = {location: "", time_of_day: "", lighting: ""};
  for (const d of directives){
    if (d.key === "場所") env.location = d.value;
    if (d.key === "時間帯") env.time_of_day = d.value;
    if (d.key === "照明") env.lighting = d.value;
  }
  return {
    model_version: 1,
    scene_id: sceneId || "STORYBOARD_01",
    header: {directives, absent_items: absent},
    environment: env,
    characters: [],
    axes: [],
    shots: cuts.sort((a, b) => a.num - b.num).map(cut => ({
      shot_id: "S" + String(cut.num).padStart(2, "0"),
      summary: cut.title,
      prompt: cut.lines.join("\n").trim(),
      overrides: [], overrides_text: "",
      camera: null, state_snapshot: {}, state_changes: [],
      dialogue: [], known_facts_added: [], provenance: {},
    })),
  };
}

/* --- 6. 生成AI連携 --- */
/* 承認状態のルール（フィールド単位）：
 *   approved / edited … 生成プロンプトへ反映する
 *   proposed / rejected … 反映しない（未承認として報告）
 *   provenanceなし … 手動入力として反映する（manual として報告）
 * provenance のキーは "人物"（全体）または "人物.フィールド"。 */
function fieldApproved(shot, actor, field){
  const prov = shot.provenance || {};
  const p = prov[`${actor}.${field}`] || prov[actor];
  if (!p) return {include: true, manual: true};
  if (p.status === "approved" || p.status === "edited")
    return {include: true, manual: false};
  return {include: false, manual: false, status: p.status};
}

function buildGenerationPrompts(model){
  const directives = model.header.directives || [];
  const unapproved = [];
  const manual = [];
  const prompts = (model.shots || []).map(shot => {
    /* overrides は同じキーのヘッダー行を置き換える（重複させない） */
    const overrideByKey = {};
    for (const o of shot.overrides || []) overrideByKey[o.key] = o.value;
    const lines = directives.map(d =>
      `${d.key}：${d.key in overrideByKey ? overrideByKey[d.key] : d.value}`);
    for (const o of shot.overrides || [])
      if (!directives.some(d => d.key === o.key))
        lines.push(`${o.key}：${o.value}`);

    for (const [actor, raw] of Object.entries(shot.state_snapshot || {})){
      const state = raw || {};
      const parts = [];
      const gate = (field, render) => {
        if (state[field] == null) return;
        const verdict = fieldApproved(shot, actor, field);
        if (!verdict.include){
          unapproved.push({shot_id: shot.shot_id,
            path: `${actor}.${field}`, status: verdict.status});
          return;
        }
        if (verdict.manual)
          manual.push({shot_id: shot.shot_id, path: `${actor}.${field}`});
        const text = render(state[field]);
        if (text) parts.push(text);
      };
      gate("posture", v => `姿勢:${v}`);
      gate("screen_position", v => `画面位置:${v.x}`);
      gate("gaze", v => v.direction ? `視線:${v.direction}` : null);
      gate("wears", wears => {
        const rendered = wears.map(w => {
          if (typeof w === "string") return w;
          const c = w.condition || {};
          const notes = [];
          if (c.wet) notes.push("濡れている");
          if (c.dirty) notes.push("汚れている");
          if (c.damage) notes.push("破損している");
          return notes.length ? `${w.item}（${notes.join("・")}）` : w.item;
        });
        return rendered.length ? `衣装:${rendered.join("、")}` : null;
      });
      if (parts.length) lines.push(`${actor} ${parts.join(" ")}`);
    }
    if (shot.prompt) lines.push(shot.prompt);
    return {shot_id: shot.shot_id, prompt: lines.join("\n")};
  });
  return {prompts, unapproved, manual};
}

/* 生成後の再検査：観測された状態（人間またはAIの目視抽出）を
 * 期待状態と照合し、食い違いを指摘する。 */
function checkGenerated(model, observed){
  const findings = [];
  const observedByShot = {};
  for (const o of observed || []) observedByShot[o.shot_id] = o;
  for (const shot of model.shots || []){
    const obs = observedByShot[shot.shot_id];
    if (!obs) continue;
    for (const [actor, raw] of Object.entries(shot.state_snapshot || {})){
      const expected = raw || {};
      const got = (obs.state_snapshot || {})[actor];
      if (!got){
        findings.push({level: "高", shot_id: shot.shot_id,
          rule: "generated_missing_actor",
          title: "生成結果に人物がいない",
          evidence: `${actor} が生成結果で確認できない。`,
          suggestion: "再生成するか、プロンプトで人物を明示する。"});
        continue;
      }
      for (const field of ["posture", "screen_position", "gaze", "hands"]){
        if (expected[field] == null || got[field] == null) continue;
        if (JSON.stringify(expected[field]) !== JSON.stringify(got[field])){
          findings.push({level: "中", shot_id: shot.shot_id,
            rule: "generated_state_mismatch",
            title: `生成結果の状態不一致（${field}）`,
            evidence: `${actor} の ${field} は期待 `
              + `${JSON.stringify(expected[field])} だが、生成結果は `
              + `${JSON.stringify(got[field])} だった。`,
            suggestion: "再生成するか、期待状態のほうを実態に合わせて承認し直す。"});
        }
      }
    }
  }
  return findings;
}

/* --- レポート出力（CUT別） --- */
function buildReport(model, findings, generation){
  const lines = [`# 継続性検査レポート: ${model.scene_id || ""}`, ""];
  lines.push("検出なしは継続性の保証ではない（記録されていない差分は検出できない）。", "");
  for (const shot of model.shots || []){
    lines.push(`## ${shot.shot_id} ${shot.summary || ""}`.trim(), "");
    const own = (findings || []).filter(f => f.shot_id === shot.shot_id);
    if (!own.length) lines.push("- 指摘なし");
    for (const f of own)
      lines.push(`- [${f.level}] ${f.title}：${f.evidence}`,
        `  - 対処案：${f.suggestion}`);
    lines.push("");
  }
  if (generation){
    lines.push("## 生成プロンプト", "");
    for (const p of generation.prompts)
      lines.push(`### ${p.shot_id}`, "", "```", p.prompt, "```", "");
    if (generation.unapproved.length){
      lines.push("## 未承認のため反映しなかった抽出", "");
      for (const u of generation.unapproved)
        lines.push(`- ${u.shot_id} ${u.path}（${u.status}）`);
      lines.push("");
    }
  }
  return lines.join("\n");
}

const api = {inheritSnapshots, stateDiff, parseStoryboard,
  buildGenerationPrompts, checkGenerated, buildReport};
if (typeof module !== "undefined" && module.exports) module.exports = api;
if (typeof window !== "undefined") window.ContinuityPipeline = api;
