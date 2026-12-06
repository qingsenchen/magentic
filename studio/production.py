"""Reviewable production plans and durable, serial render orchestration.

A plan is data until approved. Approval applies an exact revision atomically and
starts only the work shown in the confirmation card. The worker advances a run
without depending on an open browser or a long-lived LLM request.
"""

import hashlib
import json
import time

from . import audio, editorial

MAX_SHOTS = 12


def initialize(con):
    con.executescript("""
        CREATE TABLE IF NOT EXISTS approvals(
            id TEXT PRIMARY KEY, project_id TEXT NOT NULL, run_id TEXT,
            kind TEXT NOT NULL, status TEXT NOT NULL, title TEXT NOT NULL,
            revision INTEGER NOT NULL, payload TEXT NOT NULL, result TEXT,
            created REAL NOT NULL, decided REAL);
        CREATE TABLE IF NOT EXISTS productions(
            id TEXT PRIMARY KEY, project_id TEXT NOT NULL, status TEXT NOT NULL,
            plan TEXT NOT NULL, job_ids TEXT NOT NULL, fingerprint TEXT NOT NULL,
            approval_id TEXT, export_job TEXT, error TEXT,
            created REAL NOT NULL, updated REAL NOT NULL);
        CREATE UNIQUE INDEX IF NOT EXISTS active_production ON productions(project_id)
            WHERE status IN ('generating','review','exporting');
    """)


def fingerprint(project):
    """Ignore revision/media changes from successful jobs; retain editing intent."""
    scenes = [
        {k: s[k] for k in ("id", "title", "prompt", "seed", "steps", "muted")}
        for s in project["scenes"]
    ]
    clips = [
        {
            k: c[k]
            for k in ("id", "title", "text", "voice_id", "language", "start", "volume", "muted")
        }
        for c in project["audio_clips"]
    ]
    return hashlib.sha256(
        json.dumps([project["name"], project.get('story', {}), project.get('timeline_order'), scenes, clips], sort_keys=True).encode()
    ).hexdigest()


def validate_plan(value):
    if not isinstance(value, dict) or set(value) - {"title", "summary", "shots", "mode", "story"}:
        raise ValueError("制作方案格式错误")
    title, summary, shots = value.get("title"), value.get("summary"), value.get("shots")
    if not isinstance(title, str) or not 1 <= len(title.strip()) <= 80:
        raise ValueError("影片名称需要 1～80 字")
    if not isinstance(summary, str) or not 1 <= len(summary.strip()) <= 2000:
        raise ValueError("请填写不超过2000字的创作说明")
    if not isinstance(shots, list) or not 1 <= len(shots) <= MAX_SHOTS:
        raise ValueError(f"每份方案需要1～{MAX_SHOTS}镜，每镜生成5秒")
    clean = []
    for shot in shots:
        if not isinstance(shot, dict) or set(shot) - {
            "title",
            "prompt",
            "dialogue",
            "camera",
            "purpose",
        }:
            raise ValueError("方案分镜格式错误")
        for key, limit in (
            ("title", 100),
            ("prompt", 12000),
            ("dialogue", 500),
            ("camera", 500),
            ("purpose", 500),
        ):
            text = shot.get(key, "")
            if (
                not isinstance(text, str)
                or len(text) > limit
                or (key in ("title", "prompt") and not text.strip())
            ):
                raise ValueError(f"请检查分镜 {key}，长度上限为{limit}")
        clean.append(
            {
                k: shot.get(k, "").strip()
                for k in ("title", "prompt", "dialogue", "camera", "purpose")
            }
        )
    mode = value.get("mode", "replace")
    if mode not in ("append", "replace"):
        raise ValueError("方案应用方式需要为 append 或 replace")
    story = editorial.validate_story(value.get("story", {}))
    return dict(
        title=title.strip(),
        summary=summary.strip(),
        shots=clean,
        mode=mode,
        story=story,
    )


class ProductionService:
    def __init__(self, app):
        self.app = app
        self.policies = {}
        with app.db() as con:
            initialize(con)

    def register_action(self, name, describe, execute):
        """Plugins opt tools into review with a server-owned summary function."""
        if name in self.policies:
            raise ValueError("重复确认策略：" + name)
        self.policies[name] = (describe, execute)
        return lambda: self.policies.pop(name, None)

    def create(self, con, project, kind, title, payload, run_id=None):
        identity = self.app.uid()
        con.execute(
            "INSERT INTO approvals(id,project_id,run_id,kind,status,title,revision,payload,created) "
            "VALUES(?,?,?,?,?,?,?,?,?)",
            (
                identity,
                project["id"],
                run_id,
                kind,
                "pending",
                title,
                project["revision"],
                json.dumps(payload, ensure_ascii=False),
                time.time(),
            ),
        )
        return dict(
            approval_id=identity,
            status="awaiting_confirmation",
            title=title,
            message="已准备好具体操作，请用户在界面确认；尚未执行。",
        )

    def gate(self, name, args, context):
        """Only agent calls are gated. Direct UI clicks already express intent."""
        if not context.get("run_id"):
            return None
        with self.app.db() as con:
            pending = con.execute(
                "SELECT id,title FROM approvals WHERE run_id=? AND status='pending' ORDER BY created LIMIT 1",
                (context["run_id"],),
            ).fetchone()
            if pending and name not in (
                "get_project",
                "get_dialogue",
                "get_production",
                "list_jobs",
                "preview_scene",
            ):
                return dict(
                    approval_id=pending["id"],
                    status="awaiting_confirmation",
                    title=pending["title"],
                    message="本轮已有待确认内容，其他修改尚未执行。",
                )
            if name not in self.policies:
                return None
            p = self.app.project(con, context["project_id"])
            if "revision" in args and args["revision"] != p["revision"]:
                raise ValueError("项目已更新，请重新读取后准备操作")
            description = self.policies[name][0](con, p, args)
            return self.create(
                con,
                p,
                "tool",
                description["title"],
                dict(tool=name, arguments=args, **description),
                context["run_id"],
            )

    def propose(self, identity, revision, value, run_id=None):
        plan = validate_plan(value)
        with self.app.db() as con:
            p = self.app.project(con, identity)
            if p["revision"] != revision:
                raise ValueError("项目版本冲突，请重新读取后提交方案")
            con.execute(
                "UPDATE approvals SET status='superseded',decided=? WHERE project_id=? AND kind='plan' AND status='pending'",
                (time.time(), identity),
            )
            return self.create(con, p, "plan", "确认制作方案", plan, run_id)

    def state(self, identity):
        with self.app.db() as con:
            self.app.project(con, identity)
            cards = []
            for row in con.execute(
                "SELECT * FROM approvals WHERE project_id=? ORDER BY created DESC LIMIT 30",
                (identity,),
            ):
                card = dict(row)
                card["payload"] = json.loads(card["payload"])
                card["result"] = json.loads(card["result"]) if card["result"] else None
                cards.append(card)
            row = con.execute(
                "SELECT * FROM productions WHERE project_id=? ORDER BY created DESC LIMIT 1",
                (identity,),
            ).fetchone()
            production = dict(row) if row else None
            if production:
                production["plan"] = json.loads(production["plan"])
                production["job_ids"] = json.loads(production["job_ids"])
            voices = [dict(r) for r in con.execute("SELECT id,name,duration FROM voices")]
        return dict(
            approvals=cards, production=production, voices=voices, speech=audio.status(self.app)
        )

    def ask(self, identity, revision, question, options, run_id=None):
        if not isinstance(question, str) or not 1 <= len(question.strip()) <= 500:
            raise ValueError("问题需要 1～500 字")
        if not isinstance(options, list) or not 1 <= len(options) <= 3:
            raise ValueError("问题需要 1～3 个选项")
        clean = []
        for option in options:
            if not isinstance(option, dict) or set(option) - {"label", "description"}:
                raise ValueError("问题选项格式无效")
            label, description = option.get("label"), option.get("description", "")
            if (not isinstance(label, str) or not 1 <= len(label.strip()) <= 80
                    or not isinstance(description, str) or len(description) > 400):
                raise ValueError("问题选项文字无效")
            clean.append(dict(label=label.strip(), description=description.strip()))
        with self.app.db() as con:
            project = self.app.project(con, identity)
            if revision != project["revision"]:
                raise self.app.APIError(409, "项目已更新，请刷新后重试")
            return self.create(con, project, "question", question.strip(),
                               dict(question=question.strip(), options=clean), run_id)

    def decide(self, identity, approval_id, body):
        decision = body.get("decision")
        if decision not in ("approve", "reject"):
            raise ValueError("请选择确认或取消")
        # Serialize decisions and queue insertions. A double click cannot enqueue twice.
        with self.app.db() as con:
            row = con.execute(
                "SELECT * FROM approvals WHERE id=? AND project_id=?", (approval_id, identity)
            ).fetchone()
            if not row:
                raise self.app.APIError(404, "确认事项不存在")
            card = dict(row)
            if card["status"] != "pending":
                raise self.app.APIError(409, "此事项已处理，请刷新")
            p = self.app.project(con, identity)
            if body.get("revision") != p["revision"]:
                raise self.app.APIError(409, "项目已更新，请同步后确认")
            if self.app.HARNESS.service("sessions").active(con, identity):
                raise self.app.APIError(409, "请等待 AI 完成当前方案准备")
            if decision == "reject":
                result = {"status": "rejected"}
                con.execute(
                    "UPDATE productions SET status='cancelled',updated=? WHERE approval_id=? AND status='review'",
                    (time.time(), approval_id),
                )
            else:
                payload = json.loads(card["payload"])
                if card["kind"] == "question":
                    if p["revision"] != card["revision"]:
                        raise self.app.APIError(409, "项目已更新，请重新提问")
                    index, answer = body.get("option_index"), body.get("answer", "")
                    if index is not None and (type(index) is not int or not 0 <= index < len(payload["options"])):
                        raise ValueError("请选择有效选项")
                    if not isinstance(answer, str) or len(answer) > 2000 or (index is None and not answer.strip()):
                        raise ValueError("请选择选项或填写回答")
                    selected = payload["options"][index]["label"] if index is not None else ""
                    text = "；".join(part for part in (selected, answer.strip()) if part)
                    result = dict(status="answered", question=payload["question"], answer=text, option_index=index)
                elif card["kind"] == "plan":
                    if p["revision"] != card["revision"]:
                        raise self.app.APIError(
                            409, "方案准备后项目已修改，请让 AI 基于最新项目重新规划"
                        )
                    approved_plan = validate_plan(body.get("plan", payload))
                    result = self._apply_plan(con, p, approved_plan, body)
                    con.execute(
                        "UPDATE approvals SET payload=? WHERE id=?",
                        (json.dumps(approved_plan, ensure_ascii=False), approval_id),
                    )
                elif card["kind"] == "production_export":
                    result = self._export(con, p, payload, approval_id)
                else:
                    if p["revision"] != card["revision"]:
                        raise self.app.APIError(409, "操作准备后项目已修改，请重新请求此操作")
                    result = self._execute_tool(con, p, payload)
            con.execute(
                "UPDATE approvals SET status=?,result=?,decided=? WHERE id=?",
                (
                    "approved" if decision == "approve" else "rejected",
                    json.dumps(result, ensure_ascii=False),
                    time.time(),
                    approval_id,
                ),
            )
        self.app.WAKE.set()
        return result

    def _execute_tool(self, con, p, payload):
        """Execute the registered action in the one-time decision transaction."""
        tool = payload["tool"]
        if tool not in self.policies:
            raise ValueError("确认操作所需的插件未启用")
        return self.policies[tool][1](con, p, payload["arguments"])

    def _apply_plan(self, con, p, plan, body):
        if con.execute(
            "SELECT 1 FROM productions WHERE project_id=? AND status IN ('generating','review','exporting')",
            (p["id"],),
        ).fetchone():
            raise ValueError("当前制作尚未结束，请先完成或取消")
        execute = body.get("execute", False)
        if type(execute) is not bool:
            raise ValueError("execute 需要布尔值")
        voice = body.get("voice_id")
        if voice is not None and (
            not isinstance(voice, str)
            or not con.execute("SELECT 1 FROM voices WHERE id=?", (voice,)).fetchone()
        ):
            raise ValueError("参考音色不存在")
        spoken = any(s["dialogue"] for s in plan["shots"])
        if execute and spoken and (not voice or not audio.status(self.app, con)["ready"]):
            raise ValueError(
                "方案包含对白，请先部署 IndexTTS 2.5 并上传、选择参考音色，或选择仅应用方案"
            )
        if plan["mode"] == "replace":
            p["scenes"], p["audio_clips"] = [], []
            p['timeline_order'] = []
        offset = sum(s["trim_end"] - s["trim_start"] for s in editorial.cut_scenes(p))
        p['story'] = dict(plan['story'])
        scenes, clips = [], []
        for shot in plan["shots"]:
            prompt = shot["prompt"] + ("\n镜头语言：" + shot["camera"] if shot["camera"] else "")
            scene = self.app.new_scene(shot["title"], prompt)
            scene.update(camera=shot['camera'], purpose=shot['purpose'])
            # Dialogue owns the voice, while the video may keep ambient sound.
            p["scenes"].append(scene)
            p['timeline_order'].append(scene['id'])
            scenes.append(scene["id"])
            if shot["dialogue"]:
                clip = dict(
                    id=self.app.uid(),
                    title=shot["title"] + " · 对白",
                    text=shot["dialogue"],
                    voice_id=voice,
                    language="ZH",
                    start=offset,
                    trim_start=0,
                    trim_end=5,
                    volume=1,
                    muted=False,
                    asset_id=None,
                )
                p["audio_clips"].append(clip)
                clips.append(clip["id"])
            offset += 5
        p["name"] = plan["title"]
        self.app.update_project(con, p["id"], p)
        p = self.app.project(con, p["id"])
        if not execute:
            return dict(status="applied", revision=p["revision"])
        ids = self.app.enqueue(p["id"], scenes, connection=con)
        if clips:
            ids += audio.enqueue(self.app, con, p["id"], p["revision"], clips)
        production_id = self.app.uid()
        con.execute(
            "INSERT INTO productions(id,project_id,status,plan,job_ids,fingerprint,created,updated) VALUES(?,?,?,?,?,?,?,?)",
            (
                production_id,
                p["id"],
                "generating",
                json.dumps(plan, ensure_ascii=False),
                json.dumps(ids),
                fingerprint(p),
                time.time(),
                time.time(),
            ),
        )
        return dict(status="generating", production_id=production_id, job_ids=ids)

    def _export(self, con, p, payload, approval_id):
        row = con.execute(
            "SELECT * FROM productions WHERE id=? AND project_id=? AND status='review' AND approval_id=?",
            (payload["production_id"], p["id"], approval_id),
        ).fetchone()
        if not row:
            raise ValueError("制作状态已改变，请刷新")
        # Exact current revision is sent by UI; users may have trimmed dialogue at review.
        ids = self.app.enqueue(p["id"], None, export=True, connection=con)
        con.execute(
            "UPDATE productions SET status='exporting',export_job=?,updated=? WHERE id=?",
            (ids[0], time.time(), row["id"]),
        )
        return dict(status="exporting", job_ids=ids)

    def tick(self):
        """Called between queue jobs. No model calls, network I/O or blocking waits."""
        with self.app.db() as con:
            for row in con.execute(
                "SELECT * FROM productions WHERE status IN ('generating','exporting')"
            ).fetchall():
                item = dict(row)
                ids = (
                    [item["export_job"]]
                    if item["status"] == "exporting"
                    else json.loads(item["job_ids"])
                )
                jobs = [
                    con.execute("SELECT status,error FROM jobs WHERE id=?", (jid,)).fetchone()
                    for jid in ids
                ]
                if any(j and j["status"] in ("queued", "running") for j in jobs):
                    continue
                error = next(
                    (
                        j["error"] or "任务失败或被移除，请检查任务记录并重新生成"
                        for j in jobs
                        if j and j["status"] != "complete"
                    ),
                    None,
                )
                if any(j is None for j in jobs):
                    error = "制作任务记录缺失"
                if error:
                    status = "failed"
                elif item["status"] == "exporting":
                    status = "complete"
                else:
                    p = self.app.project(con, item["project_id"])
                    changed = fingerprint(p) != item["fingerprint"]
                    payload = dict(
                        production_id=item["id"],
                        changed=changed,
                        message="请顺序预览画面与对白，检查裁切、音量和时长，再确认导出。"
                        + ("制作期间项目有编辑，请特别检查最新时间线。" if changed else ""),
                    )
                    card = self.create(
                        con, p, "production_export", "素材已完成 · 确认成片导出", payload
                    )
                    con.execute(
                        "UPDATE productions SET approval_id=? WHERE id=?",
                        (card["approval_id"], item["id"]),
                    )
                    status = "review"
                con.execute(
                    "UPDATE productions SET status=?,error=?,updated=? WHERE id=?",
                    (status, error, time.time(), item["id"]),
                )
