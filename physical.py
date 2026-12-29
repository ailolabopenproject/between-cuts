#!/usr/bin/env python3
"""物理状態遷移の判定（DESIGN.md C節）のPython側。model/physical.js と同じ判定。"""
from __future__ import annotations

POSTURE_GRAPH = {
    "standing": ["standing", "walking", "staggering", "kneeling_down",
                 "sitting_down", "turning"],
    "walking": ["walking", "standing", "staggering", "turning", "running"],
    "running": ["running", "walking", "staggering", "falling"],
    "staggering": ["staggering", "standing", "falling", "kneeling_down"],
    "falling": ["falling", "kneeling", "lying", "staggering"],
    "kneeling_down": ["kneeling_down", "kneeling", "standing"],
    "kneeling": ["kneeling", "rising", "lying", "praying"],
    "praying": ["praying", "kneeling", "rising"],
    "lying": ["lying", "rising", "sitting"],
    "sitting_down": ["sitting_down", "sitting", "standing"],
    "sitting": ["sitting", "standing", "lying"],
    "rising": ["rising", "standing", "kneeling", "staggering"],
    "turning": ["turning", "standing", "walking"],
}

RECOVERY_EVENTS = {
    "wet": ["dry", "drying", "乾か", "乾い", "着替え"],
    "dirty": ["clean", "wash", "洗", "拭", "着替え"],
    "damage": ["repair", "mend", "直し", "繕", "着替え"],
    "injury": ["treat", "heal", "治療", "手当", "包帯"],
}


def has_recovery_event(shot: dict, kind: str) -> bool:
    words = RECOVERY_EVENTS.get(kind) or []
    for c in shot.get("state_changes") or []:
        if isinstance(c, dict) and any(w in str(c.get("type") or "") for w in words):
            return True
        if isinstance(c, str) and any(w in c for w in words):
            return True
    text = (shot.get("prompt") or "") + " " + (shot.get("summary") or "")
    return any(w in text for w in words)


def check_physical(model: dict) -> list[dict]:
    findings: list[dict] = []

    def add(level, shot, rule, title, evidence, suggestion):
        findings.append({"level": level, "shot_id": shot.get("shot_id"),
                         "rule": rule, "title": title,
                         "evidence": evidence, "suggestion": suggestion})

    last: dict[str, dict] = {}
    for shot in model.get("shots") or []:
        sid = shot.get("shot_id")
        for actor, raw in (shot.get("state_snapshot") or {}).items():
            state = raw or {}
            seen = last.setdefault(
                actor, {"conditions": {}, "injuries": set(),
                        "posture": None, "shot_id": None})

            posture = state.get("posture")
            if posture and seen["posture"] and posture != seen["posture"]:
                allowed = POSTURE_GRAPH.get(seen["posture"])
                if allowed and posture not in allowed:
                    add("中", shot, "posture_jump", "動作フェーズの飛躍",
                        f"{seen['shot_id']}で {actor} は「{seen['posture']}」、"
                        f"{sid}では「{posture}」になっている。"
                        "中間の動作（転倒・膝つき・起き上がり等）のカットや描写がない。",
                        "中間フェーズのカットを挟むか、動作の描写を入れる。")

            for wear in state.get("wears") or []:
                item = wear if isinstance(wear, str) else wear.get("item")
                condition = (wear.get("condition") or {}) \
                    if isinstance(wear, dict) else {}
                prev = seen["conditions"].get(item)
                if prev:
                    for kind, label in (("wet", "濡れ"), ("dirty", "汚れ"),
                                        ("damage", "破損")):
                        before, after = prev.get(kind) or 0, condition.get(kind) or 0
                        if after < before and not has_recovery_event(shot, kind):
                            add("中", shot, "condition_rewind",
                                f"衣装状態の巻き戻り（{label}）",
                                f"{seen['shot_id']}で「{item}」の{label}は {before} "
                                f"だったが、{sid}では {after} に戻っている。"
                                "乾く・洗う・直す等の描写がない。",
                                "回復の描写を入れるか、状態を引き継ぐ。")
                seen["conditions"][item] = dict(condition)

            injuries = set(state.get("injuries") or [])
            for injury in seen["injuries"]:
                if injury not in injuries \
                        and not has_recovery_event(shot, "injury"):
                    add("中", shot, "injury_vanish", "負傷の消失",
                        f"{seen['shot_id']}で {actor} には「{injury}」があったが、"
                        f"{sid}では消えている。治療・手当の描写がない。",
                        "治療の描写を入れるか、負傷を引き継ぐ。")
            seen["injuries"] = injuries
            if posture:
                seen["posture"] = posture
                seen["shot_id"] = sid
    return findings
