#!/usr/bin/env python3
"""空間・カメラ連続性の判定（DESIGN.md B節）のPython側。

model/spatial.js と同じ判定を行う。CLIは共通モデル形式の入力に対して
状態遷移の検査と合わせて実行する。
"""
from __future__ import annotations

MOVE_EVENT_TYPES = {"axis_cross", "camera_move", "character_move", "move"}
MOVE_WORDS = ["回り込", "軸を越え", "軸をまた", "移動して", "歩いて回"]


def has_move_event(shot: dict) -> bool:
    for c in shot.get("state_changes") or []:
        if isinstance(c, dict) and c.get("type") in MOVE_EVENT_TYPES:
            return True
        if isinstance(c, str) and any(w in c for w in MOVE_WORDS):
            return True
    text = (shot.get("prompt") or "") + " " + (shot.get("summary") or "")
    if any(w in text for w in MOVE_WORDS):
        return True
    movement = (shot.get("camera") or {}).get("movement") or ""
    return any(w in movement for w in ("cross", "orbit", "arc", "回り込"))


def check_spatial(model: dict) -> list[dict]:
    """[{level, shot_id, rule, title, evidence, suggestion}] を返す。
    level は 高 / 中 / 低（JS側と共通）。"""
    findings: list[dict] = []
    axes = {a["id"]: a for a in model.get("axes") or [] if a.get("id")}

    def add(level, shot, rule, title, evidence, suggestion):
        findings.append({"level": level, "shot_id": shot.get("shot_id"),
                         "rule": rule, "title": title,
                         "evidence": evidence, "suggestion": suggestion})

    last_screen: dict[str, dict] = {}
    last_relation: dict[str, dict] = {}
    prev_camera = None

    for shot in model.get("shots") or []:
        camera = shot.get("camera") or None
        snap = shot.get("state_snapshot") or {}
        sid = shot.get("shot_id")

        if camera and camera.get("axis_id") and camera.get("side"):
            axis = axes.get(camera["axis_id"])
            if axis and axis.get("camera_side") \
                    and camera["side"] != axis["camera_side"] \
                    and not has_move_event(shot):
                add("高", shot, "axis_crossing",
                    "イマジナリーライン越え（180度ルール）",
                    f"軸「{camera['axis_id']}」の基準カメラ側は"
                    f"「{axis['camera_side']}」だが、{sid}は"
                    f"「{camera['side']}」から撮っており、"
                    "軸を越える描写（カメラの回り込み・人物の移動）がない。",
                    "カメラ側を基準に合わせるか、回り込む描写を入れて軸越えを明示する。")
            elif prev_camera and prev_camera["axis_id"] == camera["axis_id"] \
                    and prev_camera["side"] != camera["side"] \
                    and not has_move_event(shot):
                add("高", shot, "axis_crossing",
                    "イマジナリーライン越え（180度ルール）",
                    f"{prev_camera['shot_id']}は軸「{camera['axis_id']}」の"
                    f"「{prev_camera['side']}」側、{sid}は"
                    f"「{camera['side']}」側から撮っており、軸を越える描写がない。",
                    "カメラ側をそろえるか、回り込む描写を入れて軸越えを明示する。")
            prev_camera = {"axis_id": camera["axis_id"],
                           "side": camera["side"], "shot_id": sid}

        for actor, raw in snap.items():
            state = raw or {}

            pos = state.get("screen_position") or {}
            if pos.get("x") in ("left", "right"):
                seen = last_screen.get(actor)
                side = camera.get("side") if camera else None
                if seen and seen["x"] != pos["x"] \
                        and (not side or not seen["side"] or side == seen["side"]) \
                        and not has_move_event(shot):
                    add("中", shot, "screen_position_flip", "画面位置の反転",
                        f"{seen['shot_id']}で {actor} は画面"
                        f"{'左' if seen['x'] == 'left' else '右'}、{sid}では画面"
                        f"{'左' if pos['x'] == 'left' else '右'}にいる。"
                        "カメラ側は変わっておらず、移動の描写もない。",
                        "画面位置をそろえるか、移動・軸越えの描写を入れる。")
                last_screen[actor] = {"x": pos["x"], "shot_id": sid, "side": side}

            gaze = state.get("gaze") or {}
            if gaze.get("target") and gaze.get("direction") in ("left", "right"):
                target = snap.get(gaze["target"]) or {}
                target_pos = target.get("screen_position") or {}
                my_pos = state.get("screen_position") or {}
                if target_pos.get("x") in ("left", "right") \
                        and my_pos.get("x") in ("left", "right") \
                        and target_pos["x"] != my_pos["x"]:
                    expected = "right" if target_pos["x"] == "right" else "left"
                    if gaze["direction"] != expected:
                        add("中", shot, "gaze_mismatch", "視線方向の不整合",
                            f"{actor} は画面{'左' if my_pos['x'] == 'left' else '右'}から"
                            f"画面{'左' if target_pos['x'] == 'left' else '右'}の "
                            f"{gaze['target']} を見るはずだが、視線は"
                            f"{'左' if gaze['direction'] == 'left' else '右'}向きになっている。",
                            "視線を相手のいる方向へ向けるか、画面位置を直す。")

            world = state.get("world_position") or {}
            if world.get("relation"):
                seen = last_relation.get(actor)
                if seen and seen["relative_to"] == world.get("relative_to") \
                        and seen["relation"] != world["relation"] \
                        and not has_move_event(shot):
                    add("中", shot, "relation_change", "人物同士の相対位置の変化",
                        f"{seen['shot_id']}で {actor} は {world.get('relative_to')} と"
                        f"「{seen['relation']}」だったが、{sid}では"
                        f"「{world['relation']}」になっており、移動の描写がない。",
                        "移動の描写を入れるか、相対位置をそろえる。")
                last_relation[actor] = {"relation": world["relation"],
                                        "relative_to": world.get("relative_to"),
                                        "shot_id": sid}
    return findings
