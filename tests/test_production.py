"""Approval transactions, production lifecycle and no-side-effect planning."""

import json
import unittest
import test_integration
from studio.production import validate_plan


def plan(dialogue=""):
    return dict(
        title="面包的秘密",
        summary="10秒短片，用面包线索完成温暖反转。",
        mode="replace",
        story=dict(markdown="# 面包的秘密\n\n狐狸把面包掰碎，喂给树下的小鸟。\n"),
        shots=[
            dict(
                title="误解",
                prompt="红狐狸从面包店拿走面包，电影写实。",
                camera="特写面包，低机位跟拍狐狸。",
                purpose="掰碎面包作为伏笔",
                dialogue=dialogue,
            ),
            dict(
                title="真相",
                prompt="同一红狐狸在树下喂受伤的小鸟，暖光。",
                camera="从面包特写缓慢拉远，揭示小鸟。",
                purpose="回收伏笔，改变观众理解",
                dialogue="",
            ),
        ],
    )


class PlanValidationTest(unittest.TestCase):
    def test_story_camera_and_bounds(self):
        clean = validate_plan(plan())
        self.assertIn("掰碎", clean["story"]["markdown"])
        self.assertIn("拉远", clean["shots"][1]["camera"])
        for bad in (
            dict(plan(), shots=[]),
            dict(plan(), shots=plan()["shots"] * 7),
            dict(plan(), story={"extra": "bad"}),
        ):
            with self.assertRaises(ValueError):
                validate_plan(bad)


class ProductionTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.server = test_integration.StudioTest
        cls.server.setUpClass()

    @classmethod
    def tearDownClass(cls):
        cls.server.tearDownClass()

    def request(self, *args, **kwargs):
        return self.server.request(*args, **kwargs)

    def new_project(self):
        return self.request("POST", "/api/projects", {"name": "制作测试"})[1]["project"]

    def proposal(self, p, value):
        # Use the running server's plugin by inserting the already validated plan card.
        import sqlite3, time, uuid

        identity = uuid.uuid4().hex
        import contextlib

        with contextlib.closing(sqlite3.connect(self.server.data / "studio.sqlite3")) as con:
            con.execute(
                "INSERT INTO approvals(id,project_id,kind,status,title,revision,payload,created) VALUES(?,?,?,?,?,?,?,?)",
                (
                    identity,
                    p["id"],
                    "plan",
                    "pending",
                    "确认制作方案",
                    p["revision"],
                    json.dumps(validate_plan(value)),
                    time.time(),
                ),
            )
            con.commit()
        return identity

    def decide(self, p, identity, **extra):
        return self.request(
            "POST",
            f'/api/projects/{p["id"]}/approvals/{identity}',
            dict(decision="approve", revision=p["revision"], **extra),
        )

    def test_confirm_generate_review_export_duplicate_and_scope(self):
        p = self.new_project()
        card = self.proposal(p, plan())
        self.assertEqual(
            self.request("GET", "/api/state?project=" + p["id"])[1]["project"]["scenes"][0][
                "title"
            ],
            "新分镜",
        )
        other = self.new_project()
        self.assertEqual(self.decide(other, card, execute=True)[0], 404)
        code, result = self.decide(p, card, execute=True)
        self.assertEqual(code, 200, result)
        self.assertEqual(self.decide(p, card, execute=True)[0], 409)
        state = self.server().wait_jobs(p["id"], result["result"]["job_ids"])
        self.assertEqual(len(state["project"]["scenes"]), 2)
        self.assertIn("低机位", state["project"]["scenes"][0]["prompt"])
        import time

        for _ in range(60):
            review = self.request("GET", f'/api/projects/{p["id"]}/production')[1]
            if review["production"]["status"] == "review":
                break
            time.sleep(0.1)
        self.assertEqual(review["production"]["status"], "review")
        self.assertFalse(
            any(j["kind"] == "export" for j in state["jobs"] if j["project_id"] == p["id"])
        )
        card = next(c for c in review["approvals"] if c["kind"] == "production_export")
        p = state["project"]
        # Review allows user edits before final export confirmation.
        p["scenes"][0]["trim_end"] = 4
        p = self.request("PUT", "/api/projects/" + p["id"], p)[1]["project"]
        code, result = self.decide(p, card["id"])
        self.assertEqual(code, 200, result)
        state = self.server().wait_jobs(p["id"], result["result"]["job_ids"])
        for _ in range(60):
            review = self.request("GET", f'/api/projects/{p["id"]}/production')[1]
            if review["production"]["status"] == "complete":
                break
            time.sleep(0.1)
        self.assertEqual(review["production"]["status"], "complete")

    def test_missing_voice_reject_stale_and_apply_without_generation(self):
        p = self.new_project()
        value = plan("别怕，我来了。")
        card = self.proposal(p, value)
        code, error = self.decide(p, card, execute=True)
        self.assertEqual(code, 400, error)
        self.assertEqual(
            self.request("GET", "/api/state?project=" + p["id"])[1]["project"]["revision"],
            p["revision"],
        )
        code, result = self.decide(p, card, execute=False)
        self.assertEqual(code, 200, result)
        current = self.request("GET", "/api/state?project=" + p["id"])[1]
        self.assertFalse(any(j["project_id"] == p["id"] for j in current["jobs"]))
        self.assertEqual(current["project"]["audio_clips"][0]["text"], "别怕，我来了。")
        p = current["project"]
        stale = self.proposal(p, plan())
        p["name"] = "已修改"
        p = self.request("PUT", "/api/projects/" + p["id"], p)[1]["project"]
        self.assertEqual(self.decide(p, stale, execute=False)[0], 409)
        self.assertEqual(
            self.request(
                "POST",
                f'/api/projects/{p["id"]}/approvals/{stale}',
                {"decision": "reject", "revision": p["revision"]},
            )[0],
            200,
        )


class GateLifecycleTest(unittest.TestCase):
    def test_pending_actions_never_execute_and_plugin_cleanup(self):
        import tempfile
        from pathlib import Path
        from studio import server
        from studio.harness.kernel import boot

        original = server.DATA
        with tempfile.TemporaryDirectory() as temp:
            try:
                server.DATA = Path(temp)
                server.initialize()
                harness = boot(server)
                with server.db() as con:
                    identity = con.execute("SELECT id FROM projects").fetchone()["id"]
                    project = server.project(con, identity)
                context = dict(project_id=identity, run_id="test-run")
                result = harness.execute(
                    "generate_scenes",
                    dict(scene_ids=[project["scenes"][0]["id"]], revision=0),
                    context,
                )
                self.assertEqual(result["status"], "awaiting_confirmation")
                blocked = harness.execute(
                    "rename_project", dict(name="不应发生", revision=0), context
                )
                self.assertEqual(blocked["approval_id"], result["approval_id"])
                with server.db() as con:
                    self.assertEqual(con.execute("SELECT COUNT(*) FROM jobs").fetchone()[0], 0)
                    self.assertEqual(server.project(con, identity)["name"], project["name"])
                service = harness.service("production")
                self.assertEqual(set(service.policies), {
                    "generate_scenes", "generate_dialogue", "export_video",
                    "delete_scene", "delete_dialogue", "delete_image_layer",
                })
                harness.close()
                self.assertEqual(service.policies, {})
            finally:
                server.DATA = original
