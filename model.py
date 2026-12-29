#!/usr/bin/env python3
"""Continuity Checker 共通データモデル（DESIGN.md A節）のPython側。

model/model.js と同じ変換を行う。CLI（continuity.py）は共通モデル形式の
JSONも受け付け、状態遷移シーンへ変換して検査する。
"""
from __future__ import annotations

MODEL_VERSION = 1


def is_model(data) -> bool:
    """共通モデル形式かどうか。状態遷移シーンとの判別は
    header / characters / axes / model_version の有無で行う。"""
    return isinstance(data, dict) and any(
        key in data for key in ("model_version", "header", "characters", "axes"))


def _wears_to_state(wears):
    return [w if isinstance(w, str) else w.get("item") for w in wears or []]


def _snapshot_to_state(snap):
    out = {}
    for actor, raw in (snap or {}).items():
        state = dict(raw or {})
        state["wears"] = _wears_to_state(state.get("wears"))
        out[actor] = state
    return out


def model_to_state_scene(model: dict) -> dict:
    scene = {
        "scene_id": model.get("scene_id"),
        "environment": dict(model.get("environment") or {}),
        "shots": [],
    }
    if model.get("continuity_mode"):
        scene["continuity_mode"] = model["continuity_mode"]
    for shot in model.get("shots") or []:
        out = {
            "shot_id": shot.get("shot_id"),
            "summary": shot.get("summary") or shot.get("prompt") or "",
            "state_snapshot": _snapshot_to_state(shot.get("state_snapshot")),
            "state_changes": shot.get("state_changes") or [],
            "known_facts_added": shot.get("known_facts_added") or [],
        }
        for key in ("prompt", "camera", "environment_override", "dialogue",
                    "continuity_allow", "provenance"):
            if shot.get(key):
                out[key] = shot[key]
        scene["shots"].append(out)
    return scene


def validate_model(model) -> list[str]:
    errors: list[str] = []
    if not isinstance(model, dict):
        return ["トップレベルはオブジェクトである必要があります"]
    if not isinstance(model.get("scene_id"), str) or not model["scene_id"]:
        errors.append("scene_id は文字列である必要があります")
    if not isinstance(model.get("environment"), dict):
        errors.append("environment はオブジェクトである必要があります")
    shots = model.get("shots")
    if not isinstance(shots, list) or not shots:
        errors.append("shots は1件以上の配列である必要があります")
        return errors
    seen: set[str] = set()
    for i, shot in enumerate(shots):
        if not isinstance(shot, dict):
            errors.append(f"shots[{i}] はオブジェクトである必要があります")
            continue
        sid = shot.get("shot_id")
        if not isinstance(sid, str) or not sid:
            errors.append(f"shots[{i}].shot_id は文字列である必要があります")
        elif sid in seen:
            errors.append(f"shot_id '{sid}' が重複しています")
        else:
            seen.add(sid)
        snap = shot.get("state_snapshot")
        if snap is not None and not isinstance(snap, dict):
            errors.append(f"{sid}: state_snapshot はオブジェクトである必要があります")
    for axis in model.get("axes") or []:
        if not isinstance(axis, dict) or not axis.get("id") \
                or not isinstance(axis.get("between"), list) \
                or len(axis["between"]) != 2:
            errors.append("axes の各要素には id と2要素の between が必要です")
    return errors
