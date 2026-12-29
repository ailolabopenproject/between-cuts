/* 物理状態遷移の判定（DESIGN.md C節）
 *
 * 動作フェーズの遷移グラフと、衣装状態（濡れ・汚れ・破損）・負傷の
 * 単調性を検査する。状態が元へ戻るには、乾く・洗う・直す・治療する
 * イベントの描写が必要である。
 */
"use strict";

/* 姿勢・動作フェーズの許容遷移。ここにない遷移は「飛躍」として指摘する。
 * 例: standing → kneeling は falling / kneeling_down を挟まないと不自然。 */
const POSTURE_GRAPH = {
  standing: ["standing", "walking", "staggering", "kneeling_down",
             "sitting_down", "turning"],
  walking: ["walking", "standing", "staggering", "turning", "running"],
  running: ["running", "walking", "staggering", "falling"],
  staggering: ["staggering", "standing", "falling", "kneeling_down"],
  falling: ["falling", "kneeling", "lying", "staggering"],
  kneeling_down: ["kneeling_down", "kneeling", "standing"],
  kneeling: ["kneeling", "rising", "lying", "praying"],
  praying: ["praying", "kneeling", "rising"],
  lying: ["lying", "rising", "sitting"],
  sitting_down: ["sitting_down", "sitting", "standing"],
  sitting: ["sitting", "standing", "lying"],
  rising: ["rising", "standing", "kneeling", "staggering"],
  turning: ["turning", "standing", "walking"],
};

const RECOVERY_EVENTS = {
  wet: ["dry", "drying", "乾か", "乾い", "着替え"],
  dirty: ["clean", "wash", "洗", "拭", "着替え"],
  damage: ["repair", "mend", "直し", "繕", "着替え"],
  injury: ["treat", "heal", "治療", "手当", "包帯"],
};

function hasRecoveryEvent(shot, kind){
  const words = RECOVERY_EVENTS[kind] || [];
  for (const c of shot.state_changes || []){
    if (c && typeof c === "object"
        && words.some(w => String(c.type || "").includes(w))) return true;
    if (typeof c === "string" && words.some(w => c.includes(w))) return true;
  }
  const text = (shot.prompt || "") + " " + (shot.summary || "");
  return words.some(w => text.includes(w));
}

function checkPhysical(model){
  const findings = [];
  const add = (level, shot, rule, title, evidence, suggestion) =>
    findings.push({level, shot_id: shot.shot_id, rule, title,
      evidence, suggestion});
  const last = {}; // actor -> {posture, shot_id, conditions:{item:{...}}, injuries:Set}

  for (const shot of model.shots || []){
    for (const [actor, raw] of Object.entries(shot.state_snapshot || {})){
      const state = raw || {};
      const seen = last[actor] || {conditions: {}, injuries: new Set()};

      /* --- 姿勢フェーズの飛躍 --- */
      if (state.posture && seen.posture && state.posture !== seen.posture){
        const allowed = POSTURE_GRAPH[seen.posture];
        if (allowed && !allowed.includes(state.posture)){
          add("中", shot, "posture_jump", "動作フェーズの飛躍",
            `${seen.shot_id}で ${actor} は「${seen.posture}」、`
            + `${shot.shot_id}では「${state.posture}」になっている。`
            + "中間の動作（転倒・膝つき・起き上がり等）のカットや描写がない。",
            "中間フェーズのカットを挟むか、動作の描写を入れる。");
        }
      }

      /* --- 衣装状態の単調性 --- */
      for (const wear of state.wears || []){
        const item = typeof wear === "string" ? wear : wear.item;
        const condition = (typeof wear === "object" && wear.condition) || {};
        const prev = seen.conditions[item];
        if (prev){
          for (const kind of ["wet", "dirty", "damage"]){
            const before = prev[kind] || 0, after = condition[kind] || 0;
            if (after < before && !hasRecoveryEvent(shot, kind)){
              const label = {wet: "濡れ", dirty: "汚れ", damage: "破損"}[kind];
              add("中", shot, "condition_rewind", `衣装状態の巻き戻り（${label}）`,
                `${seen.shot_id}で「${item}」の${label}は ${before} だったが、`
                + `${shot.shot_id}では ${after} に戻っている。`
                + "乾く・洗う・直す等の描写がない。",
                "回復の描写を入れるか、状態を引き継ぐ。");
            }
          }
        }
        seen.conditions[item] = Object.assign({}, condition);
      }

      /* --- 負傷の消失 --- */
      const injuries = new Set(state.injuries || []);
      for (const injury of seen.injuries){
        if (!injuries.has(injury) && !hasRecoveryEvent(shot, "injury")){
          add("中", shot, "injury_vanish", "負傷の消失",
            `${seen.shot_id}で ${actor} には「${injury}」があったが、`
            + `${shot.shot_id}では消えている。治療・手当の描写がない。`,
            "治療の描写を入れるか、負傷を引き継ぐ。");
        }
      }
      seen.injuries = injuries;
      if (state.posture){
        seen.posture = state.posture;
        seen.shot_id = shot.shot_id;
      }
      last[actor] = seen;
    }
  }
  return findings;
}

const api = {checkPhysical, POSTURE_GRAPH, hasRecoveryEvent};
if (typeof module !== "undefined" && module.exports) module.exports = api;
if (typeof window !== "undefined") window.ContinuityPhysical = api;
