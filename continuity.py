#!/usr/bin/env python3
"""マルチショット／マルチカット継続性チェッカー v0.1

シーンJSONのショット列を順に読み、前ショットの state_snapshot と
現ショットの state_snapshot の差分が state_changes で説明できるかを検証する。
自動修正はしない。矛盾・記録不足を確認候補として報告するだけである。

使い方:
    python3 continuity.py scene.json
    python3 continuity.py scene.json --json
    python3 continuity.py scene.json --strict   # WARNでも終了コード1

終了コード: 0=ERRORなし / 1=ERRORあり（--strict時はWARNでも1） / 2=入力エラー
依存ライブラリなし（Python 3.10+）。
"""
from __future__ import annotations

import argparse
import json
import sys
from dataclasses import asdict, dataclass

# ---------------------------------------------------------------- findings

@dataclass
class Finding:
    severity: str  # "ERROR" | "WARN"
    shot_id: str
    rule: str
    title: str
    evidence: str
    suggestion: str

    def render(self) -> str:
        return (
            f"[{self.severity}] {self.shot_id} | {self.title}\n"
            f"  根拠: {self.evidence}\n"
            f"  修正案: {self.suggestion}"
        )


# ---------------------------------------------------------------- helpers

# 環境表現の同義カテゴリ。文字列完全一致だと「夕暮れ」と「夕方」を
# 逸脱と誤判定するため、既知の語はカテゴリで比べる。
TIME_CATEGORIES = [
    ("day", ["真昼", "正午", "昼下がり", "昼"]),
    ("morning", ["早朝", "朝"]),
    ("dusk", ["夕暮れ", "夕方", "黄昏", "日没"]),
    ("night", ["深夜", "夜中", "夜"]),
]
LIGHT_CATEGORIES = [
    ("sunlight", ["直射日光", "太陽光", "日光", "陽光"]),
    ("streetlight", ["街灯", "外灯"]),
    ("moonlight", ["月明かり", "月光"]),
    ("indoor", ["蛍光灯", "室内灯", "天井灯"]),
    ("flame", ["ろうそく", "蝋燭", "炎", "松明"]),
]


def category_of(value: str, table: list[tuple[str, list[str]]]) -> str | None:
    for name, keywords in table:
        if any(k in value for k in keywords):
            return name
    return None


def structured_changes(shot: dict) -> list[dict]:
    return [c for c in shot.get("state_changes", []) if isinstance(c, dict)]


def string_changes(shot: dict) -> list[str]:
    return [c for c in shot.get("state_changes", []) if isinstance(c, str)]


def explained(shot: dict, actor: str, item: str, types: set[str],
              keywords: list[str]) -> bool:
    """差分が state_changes で説明されているか。

    構造化イベント（type/actor/item の一致）を正とする。
    旧形式の文字列は「品目名＋動作キーワード」を含む場合だけ
    説明として数える（意味理解ではなくキーワード照合）。
    """
    for c in structured_changes(shot):
        if c.get("type") in types and c.get("actor") == actor and c.get("item") == item:
            return True
    for s in string_changes(shot):
        if item in s and any(k in s for k in keywords):
            return True
    return False


def hand_of(state: dict, item: str) -> str | None:
    hands = state.get("hands", {}) or {}
    left, right = hands.get("left") == item, hands.get("right") == item
    if left and right:
        return "both"
    if left:
        return "left"
    if right:
        return "right"
    return None


def held_items(state: dict) -> set[str]:
    hands = state.get("hands", {}) or {}
    return {v for v in hands.values() if v}


# ---------------------------------------------------------------- validation

def validate(scene: dict) -> list[str]:
    errors: list[str] = []
    if not isinstance(scene, dict):
        return ["トップレベルはオブジェクトである必要があります"]
    for key in ("scene_id", "environment", "shots"):
        if key not in scene:
            errors.append(f"必須キー '{key}' がありません")
    env = scene.get("environment")
    if not isinstance(env, dict):
        errors.append("environment はオブジェクトである必要があります")
    else:
        for key in ("location", "time_of_day", "lighting"):
            if key not in env:
                errors.append(f"environment.{key} がありません")
            elif not isinstance(env[key], str):
                errors.append(f"environment.{key} は文字列である必要があります")
    shots = scene.get("shots")
    if not isinstance(shots, list) or not shots:
        errors.append("shots は1件以上の配列である必要があります")
        return errors
    seen: set[str] = set()
    for i, shot in enumerate(shots):
        if not isinstance(shot, dict):
            errors.append(f"shots[{i}] はオブジェクトである必要があります")
            continue
        sid = shot.get("shot_id", f"#{i}")
        if not isinstance(sid, str):
            errors.append(f"shots[{i}].shot_id は文字列である必要があります")
            sid = f"#{i}"
        if sid in seen:
            errors.append(f"shot_id '{sid}' が重複しています")
        seen.add(sid)
        for key in ("shot_id", "summary", "state_snapshot",
                    "state_changes", "known_facts_added"):
            if key not in shot:
                errors.append(f"{sid}: 必須キー '{key}' がありません")
        for key in ("state_changes", "known_facts_added", "dialogue"):
            if key in shot and not isinstance(shot[key], list):
                errors.append(f"{sid}: {key} は配列である必要があります")
        snap = shot.get("state_snapshot")
        if not isinstance(snap, dict):
            errors.append(f"{sid}: state_snapshot はオブジェクトである必要があります")
            continue
        for actor, state in snap.items():
            if not isinstance(state, dict) or "wears" not in state or "hands" not in state:
                errors.append(f"{sid}: {actor} の state には wears と hands が必要です")
                continue
            if not isinstance(state["wears"], list):
                errors.append(f"{sid}: {actor}.wears は配列である必要があります")
            if not isinstance(state["hands"], dict):
                errors.append(f"{sid}: {actor}.hands はオブジェクトである必要があります")
    return errors


# ---------------------------------------------------------------- rules

def check_scene(scene: dict) -> tuple[list[Finding], int]:
    """(findings, 許容マークで抑制した件数) を返す。"""
    findings: list[Finding] = []
    suppressed = 0
    # continuity_mode: "continuous"（既定）では説明のない差分を重く見る。
    # "ellipsis_allowed"（カット間で時間経過を許す）では一段階下げる。
    ellipsis = scene.get("continuity_mode") == "ellipsis_allowed"
    env = scene["environment"]
    shots = scene["shots"]

    # fact_id -> 知っている人物の集合。"*" は全員既知（旧形式の文字列）。
    known: dict[str, set[str]] = {}
    # 過去に着ていたが脱いだ衣装（巻き戻り検出用）: (actor, item)
    removed_wears: set[tuple[str, str]] = set()

    def add(shot: dict, finding: Finding) -> None:
        nonlocal suppressed
        for allow in shot.get("continuity_allow", []) or []:
            if isinstance(allow, dict) and allow.get("rule") == finding.rule \
                    and allow.get("reason"):
                suppressed += 1
                return
        findings.append(finding)

    prev: dict | None = None
    # 人物ごとの最後の状態。1カット退場して戻った場合も、退場前の
    # 状態と比較する（退場を挟むので指摘は一段下げる）。
    last_seen: dict[str, tuple[dict, str]] = {}
    for shot in shots:
        sid = shot["shot_id"]
        snap: dict = shot["state_snapshot"]

        # --- 同一ショット内で同一品目を複数人が持っていないか
        holders: dict[str, list[str]] = {}
        for actor, state in snap.items():
            for item in held_items(state):
                holders.setdefault(item, []).append(actor)
        for item, actors in holders.items():
            if len(actors) > 1:
                add(shot, Finding(
                    "WARN", sid, "duplicate_possession",
                    "所持品の重複（要確認）",
                    f"「{item}」を {' と '.join(actors)} が同時に持っている。"
                    "同一物なら不可能、別物なら品目名を分ける必要がある。",
                    f"同一物なら保持者を1人に絞る。別物なら「{item}（Aの）」等と区別する。"))

        # --- take_from の入手元が実在するか
        for c in structured_changes(shot):
            if c.get("type") == "take_from" and c.get("source_item"):
                actor, src = c.get("actor"), c["source_item"]
                state = snap.get(actor, {})
                available = src in (state.get("wears") or []) or src in held_items(state)
                if not available:
                    add(shot, Finding(
                        "ERROR", sid, "item_source_unavailable",
                        "入手元が存在しない",
                        f"{actor} が「{c.get('item')}」を「{src}」から取り出しているが、"
                        f"このショットで {actor} は「{src}」を着用も保持もしていない。",
                        "入手元を現在身につけている物に替えるか、入手元を取り戻すカットを挟む。"))

        # --- 前ショットとの差分
        if prev is not None:
            prev_snap: dict = prev["state_snapshot"]
            for actor, state in snap.items():
                if actor in prev_snap:
                    pstate, prev_sid, gap = prev_snap[actor], prev["shot_id"], False
                elif actor in last_seen:
                    pstate, prev_sid = last_seen[actor]
                    gap = True
                else:
                    continue  # 初登場自体は咎めない（画面外からの入場があり得る）

                # 手の遷移
                for item in held_items(pstate) | held_items(state):
                    before, after = hand_of(pstate, item), hand_of(state, item)
                    if before and after and before != after and "both" not in (before, after):
                        if not explained(shot, actor, item,
                                         {"transfer_hand", "pick_up", "take_from"},
                                         ["持ち替え", "持ち替える", "移す", "渡す"]):
                            add(shot, Finding(
                                "WARN" if (ellipsis or gap) else "ERROR", sid,
                                "prop_hand_switch", "小道具の左右遷移（要確認）",
                                f"{prev_sid}で {actor}.hands.{before}=\"{item}\" だったが、"
                                f"{sid}で state_changes に持ち替え記録がないまま "
                                f"{after}=\"{item}\" へ移動。",
                                f"{sid}の描写に「持ち替える」を入れるか、"
                                f"{prev_sid}時点の保持手を合わせる。"))
                    elif not before and after:
                        if not explained(shot, actor, item,
                                         {"pick_up", "take_from", "give", "receive"},
                                         ["拾う", "取る", "取り出す", "受け取る", "手に取る"]):
                            add(shot, Finding(
                                "WARN", sid, "prop_appears",
                                "小道具の出現に記録がない",
                                f"{prev_sid}で持っていなかった「{item}」を"
                                f"{sid}で {actor} が持っているが、入手の記録がない。",
                                "state_changes に pick_up / take_from を記録するか、"
                                "入手カットを挟む。"))
                    elif before and not after:
                        if not explained(shot, actor, item,
                                         {"put_down", "give", "drop", "store"},
                                         ["置く", "渡す", "しまう", "落とす", "手放す"]):
                            add(shot, Finding(
                                "WARN", sid, "prop_disappears",
                                "小道具の消失に記録がない",
                                f"{prev_sid}で {actor} が持っていた「{item}」が"
                                f"{sid}で消えているが、手放した記録がない。",
                                "state_changes に put_down / give 等を記録するか、"
                                "保持を続ける。"))

                # 衣装の遷移
                prev_wears = set(pstate.get("wears") or [])
                cur_wears = set(state.get("wears") or [])
                for item in sorted(cur_wears - prev_wears):
                    if explained(shot, actor, item, {"add_wear"},
                                 ["羽織", "着る", "着直す", "被る", "巻く"]):
                        removed_wears.discard((actor, item))
                    elif (actor, item) in removed_wears:
                        add(shot, Finding(
                            "ERROR", sid, "wears_rewind", "衣装・所持品の巻き戻り",
                            f"以前のショットで脱いだ「{item}」が、羽織り直す記録のないまま"
                            f"{sid}の wears に再出現している。",
                            "その衣装に依存する描写（ポケットから出す等）を"
                            "現在着ている物へ替えるか、羽織り直すカットを挟む。"))
                    else:
                        add(shot, Finding(
                            "WARN", sid, "wears_unexplained_add",
                            "説明のない衣装の追加",
                            f"「{item}」が {sid} で突然 wears に現れている。",
                            "add_wear を記録するか、着用カットを挟む。"))
                for item in sorted(prev_wears - cur_wears):
                    removed_wears.add((actor, item))
                    if not explained(shot, actor, item, {"remove_wear"},
                                     ["脱ぐ", "脱い", "外す", "取る"]):
                        add(shot, Finding(
                            "WARN", sid, "wears_unexplained_remove",
                            "説明のない衣装の消失",
                            f"「{item}」が {sid} で wears から消えているが、"
                            "脱いだ記録がない。",
                            "remove_wear を記録するか、着用を続ける。"))

        # --- 環境・照明の逸脱
        override = shot.get("environment_override") or {}
        if override and not override.get("reason"):
            drifts = []
            for field, table, label in (
                    ("time_of_day", TIME_CATEGORIES, "時間帯"),
                    ("lighting", LIGHT_CATEGORIES, "照明"),
                    ("location", [], "場所")):
                base, over = env.get(field), override.get(field)
                if not over or over == base:
                    continue
                base_cat = category_of(base or "", table)
                over_cat = category_of(over, table)
                if base_cat and base_cat == over_cat:
                    continue  # 同義表現（夕暮れ／夕方など）
                drifts.append(f"{label}「{base}」→「{over}」")
            if drifts:
                add(shot, Finding(
                    "WARN", sid, "environment_drift", "環境・照明の逸脱",
                    f"scene.environment は「{env.get('time_of_day')}／"
                    f"{env.get('lighting')}」だが、{sid}で "
                    + "、".join(drifts) + " に変化している（理由の記録なし）。",
                    "回想・夢等でなければシーン属性に合わせる。"
                    "意図的なら environment_override.reason に理由を書く。"))

        # --- 知識の先行開示
        # 同一ショット内の known_facts_added は、セリフより先に成立した
        # ものとして扱う。成立がセリフより後なら次ショットへ移すこと。
        for fact in shot.get("known_facts_added", []) or []:
            if isinstance(fact, str):
                known.setdefault(fact, set()).add("*")
            elif isinstance(fact, dict) and fact.get("fact_id"):
                known.setdefault(fact["fact_id"], set()).update(
                    fact.get("known_by") or [])
        for line in shot.get("dialogue", []) or []:
            speaker = line.get("speaker")
            for fact_id in line.get("uses_facts", []) or []:
                knowers = known.get(fact_id, set())
                if "*" not in knowers and speaker not in knowers:
                    add(shot, Finding(
                        "WARN", sid, "knowledge_leak", "知識・セリフの先行開示",
                        f"「{fact_id}」が提示・確認されたログがないまま、"
                        f"{speaker} が既知前提で発話している"
                        f"（セリフ:「{line.get('text', '')}」）。",
                        "直前に証拠品・盗聴・回想カットを追加するか、"
                        "推測形のセリフに変更する。"))

        for actor, state in snap.items():
            last_seen[actor] = (state, sid)
        prev = shot

    return findings, suppressed


# ---------------------------------------------------------------- main

def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="マルチショット継続性チェッカー")
    parser.add_argument("scene", help="シーンJSONファイル")
    parser.add_argument("--json", action="store_true", help="JSON形式で出力")
    parser.add_argument("--strict", action="store_true", help="WARNでも終了コード1")
    args = parser.parse_args(argv)

    try:
        with open(args.scene, encoding="utf-8") as f:
            scene = json.load(f)
    except (OSError, json.JSONDecodeError) as e:
        print(f"入力エラー: {e}", file=sys.stderr)
        return 2

    # 共通データモデル形式（DESIGN.md）も受け付け、変換して検査する
    try:
        from model import is_model, model_to_state_scene, validate_model
    except ImportError:  # model.py がない環境では従来形式のみ
        is_model = None
    spatial_findings = []
    if is_model is not None and is_model(scene):
        errors = validate_model(scene)
        if errors:
            for e in errors:
                print(f"[ERROR] 入力 | {e}", file=sys.stderr)
            return 2
        # 空間・カメラ連続性と物理状態はモデル側の情報で判定する
        try:
            from spatial import check_spatial
            from physical import check_physical
            spatial_findings = [
                Finding("ERROR" if f["level"] == "高" else "WARN",
                        f["shot_id"], f["rule"], f["title"],
                        f["evidence"], f["suggestion"])
                for f in check_spatial(scene) + check_physical(scene)]
        except ImportError:
            spatial_findings = []
        scene = model_to_state_scene(scene)

    errors = validate(scene)
    if errors:
        for e in errors:
            print(f"[ERROR] 入力 | {e}", file=sys.stderr)
        return 2

    findings, suppressed = check_scene(scene)
    findings = findings + spatial_findings
    n_error = sum(1 for f in findings if f.severity == "ERROR")
    n_warn = sum(1 for f in findings if f.severity == "WARN")

    if args.json:
        print(json.dumps({
            "scene_id": scene["scene_id"],
            "errors": n_error, "warnings": n_warn, "suppressed": suppressed,
            "findings": [asdict(f) for f in findings],
        }, ensure_ascii=False, indent=2))
    else:
        for f in findings:
            print(f.render())
            print()
        print(f"結果: ERROR {n_error}件 / WARN {n_warn}件"
              + (f"（許容マークで抑制 {suppressed}件）" if suppressed else ""))
        if not findings:
            print("検出なし。ただしこれは継続性の保証ではない"
                  "（記録されていない差分は検出できない）。")

    if n_error or (args.strict and n_warn):
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
