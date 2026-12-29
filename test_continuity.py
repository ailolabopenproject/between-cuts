#!/usr/bin/env python3
"""continuity.py のテスト。実行: python3 -m unittest test_continuity -v"""
import copy
import json
import os
import unittest

from continuity import check_scene, validate
from model import is_model, model_to_state_scene, validate_model

HERE = os.path.dirname(os.path.abspath(__file__))


def load(name):
    with open(os.path.join(HERE, "examples", name), encoding="utf-8") as f:
        return json.load(f)


def rules(scene):
    findings, _ = check_scene(scene)
    return [(f.severity, f.shot_id, f.rule) for f in findings]


class TestExamples(unittest.TestCase):
    def test_broken_scene_reproduces_four_findings(self):
        self.assertEqual(rules(load("broken-scene.json")), [
            ("ERROR", "S02", "prop_hand_switch"),
            ("ERROR", "S03", "wears_rewind"),
            ("WARN", "S04", "environment_drift"),
            ("WARN", "S04", "knowledge_leak"),
        ])

    def test_fixed_scene_is_clean(self):
        # 夕暮れ→夕方 は同義カテゴリなので逸脱にならないことも含む
        self.assertEqual(rules(load("fixed-scene.json")), [])


class TestRules(unittest.TestCase):
    def setUp(self):
        self.scene = load("fixed-scene.json")

    def test_legacy_string_change_explains_transfer(self):
        scene = copy.deepcopy(self.scene)
        scene["shots"][1]["state_changes"] = [
            "Aが封筒を右手に持ち替える",
            {"type": "remove_wear", "actor": "A", "item": "濡れたトレンチコート"},
        ]
        self.assertEqual(rules(scene), [])

    def test_ellipsis_downgrades_hand_switch(self):
        scene = load("broken-scene.json")
        scene["continuity_mode"] = "ellipsis_allowed"
        self.assertIn(("WARN", "S02", "prop_hand_switch"), rules(scene))

    def test_allow_mark_suppresses_with_reason(self):
        scene = load("broken-scene.json")
        scene["shots"][3]["continuity_allow"] = [
            {"rule": "environment_drift", "reason": "回想シーン"}]
        findings, suppressed = check_scene(scene)
        self.assertEqual(suppressed, 1)
        self.assertNotIn("environment_drift", [f.rule for f in findings])

    def test_override_reason_is_intentional(self):
        scene = load("broken-scene.json")
        scene["shots"][3]["environment_override"]["reason"] = "夢の中"
        self.assertNotIn("environment_drift",
                         [r for _, _, r in rules(scene)])

    def test_take_from_missing_source_is_error(self):
        scene = copy.deepcopy(self.scene)
        scene["shots"][2]["state_changes"] = [
            {"type": "take_from", "actor": "A", "item": "鍵",
             "source_item": "濡れたトレンチコート"}]  # S02で脱ぎ済み
        self.assertIn(("ERROR", "S03", "item_source_unavailable"), rules(scene))

    def test_legacy_string_fact_counts_as_known_by_all(self):
        scene = copy.deepcopy(self.scene)
        scene["shots"][2]["known_facts_added"] = ["金庫の番号（0412）"]
        self.assertEqual(rules(scene), [])

    def test_fact_known_only_by_other_person_still_leaks(self):
        scene = copy.deepcopy(self.scene)
        scene["shots"][2]["known_facts_added"] = [
            {"fact_id": "金庫の番号（0412）", "known_by": ["A"],
             "source": "封筒の裏のメモ"}]
        self.assertIn(("WARN", "S04", "knowledge_leak"), rules(scene))

    def test_duplicate_shot_id_is_input_error(self):
        scene = copy.deepcopy(self.scene)
        scene["shots"][1]["shot_id"] = "S01"
        self.assertTrue(any("重複" in e for e in validate(scene)))

    def test_both_hands_to_one_hand_is_not_switch(self):
        scene = copy.deepcopy(self.scene)
        snap1 = scene["shots"][0]["state_snapshot"]
        actor = next(iter(snap1))
        snap1[actor]["hands"] = {"left": "旗", "right": "旗"}
        scene["shots"][1]["state_snapshot"][actor]["hands"] = {
            "left": None, "right": "旗"}
        self.assertNotIn("prop_hand_switch",
                         [r for _, _, r in rules(scene)])

    def test_returning_actor_compared_with_before_absence(self):
        scene = copy.deepcopy(self.scene)
        snap1 = scene["shots"][0]["state_snapshot"]
        actor = next(iter(snap1))
        item = next(v for v in snap1[actor]["hands"].values() if v)
        side = next(k for k, v in snap1[actor]["hands"].items() if v == item)
        other = "right" if side == "left" else "left"
        # S02で退場、S03で逆手に持って戻る
        scene["shots"][1]["state_snapshot"] = {}
        scene["shots"][2]["state_snapshot"][actor]["hands"] = {
            "left": item if other == "left" else None,
            "right": item if other == "right" else None}
        scene["shots"][2]["state_changes"] = []
        self.assertIn("prop_hand_switch", [r for _, _, r in rules(scene)])

    def test_environment_string_is_input_error(self):
        scene = copy.deepcopy(self.scene)
        scene["environment"] = "夕暮れの路地"
        self.assertTrue(validate(scene))

    def test_broken_shapes_are_input_errors_not_crashes(self):
        for mutate in (
                lambda s: s.update(shots="S01"),
                lambda s: s["shots"].__setitem__(0, "S01"),
                lambda s: s["shots"][0].update(state_snapshot=None),
                lambda s: s["shots"][0].update(state_changes="持ち替え"),
        ):
            scene = copy.deepcopy(self.scene)
            mutate(scene)
            self.assertTrue(validate(scene))

    def test_spatial_axis_crossing_detected(self):
        from spatial import check_spatial
        model = load("model-scene.json")
        model["shots"][1]["camera"] = {
            "axis_id": "axis_jeanne_altar", "side": "north"}
        found = [f["rule"] for f in check_spatial(model)]
        self.assertIn("axis_crossing", found)

    def test_common_model_example_is_accepted(self):
        model = load("model-scene.json")
        self.assertTrue(is_model(model))
        self.assertEqual(validate_model(model), [])
        scene = model_to_state_scene(model)
        self.assertEqual(validate(scene), [])
        self.assertEqual(rules(scene), [])


if __name__ == "__main__":
    unittest.main()
