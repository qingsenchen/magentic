"""Bounded agent loop plugin. All model, session, tool and prompt capabilities injected."""
import json
import threading
from .. import references
NAME = 'bounded-agent-loop'
DESCRIPTION = '每轮最多 8 次模型请求 / 24 次工具调用的 Agent 执行器'
REQUIRES = ('sessions', 'models', 'workspace', 'roles', 'references')

def submit(app, identity, body):
    text = body.get('message')
    role = body.get('role', 'planner')
    if not isinstance(text, str) or not 1 <= len(text.strip()) <= 12000:
        raise ValueError('请输入 1～12000 字的消息')
    harness = app.HARNESS
    if not isinstance(role, str) or role not in harness.service('roles'):
        raise ValueError('Agent 角色无效')
    sessions = harness.service('sessions')
    with app.db() as con:
        p = app.project(con, identity)
        if body.get('revision') != p['revision']:
            raise app.APIError(409, '项目已更新，请同步项目后再发送')
        selected = body.get('selected_scene')
        if selected is not None and selected not in {s['id'] for s in p['scenes']}:
            raise ValueError('所选分镜不存在')
        from .. import assets
        assets.attach(app, con, p)
        attached = harness.service('references').resolve(p, body.get('references', []))
        if sessions.active(con, identity):
            raise app.APIError(409, '当前项目的 AI 正在处理上一条消息')
        row, model, label = harness.service('models').resolve(con, role)
        run_id = sessions.create(con, identity, text, role, selected, label, references=attached)
    threading.Thread(target=run, args=(app, identity, run_id, row, model), daemon=True).start()
    return run_id


def run(app, identity, run_id, row, model):
    harness = app.HARNESS
    sessions = harness.service('sessions')
    def event(app, run_id, kind, content):
        harness.emit('session/event', dict(run_id=run_id, kind=kind, content=content))
    try:
        current, previous = sessions.load(identity, run_id)
        messages = [{'role': 'system', 'content': harness.system_prompt() + '\n' + harness.service('roles').get(current['agent_role'], '')}]
        # Keep full tool-call groups together; never truncate into orphaned tool messages.
        used = 0
        groups = []
        for old in previous:
            group = [{'role': 'user', 'content': references.user_content(old)}] + json.loads(old['messages'])
            size = len(json.dumps(group, ensure_ascii=False))
            if used + size > 45000:
                break
            groups.append(group)
            used += size
        for group in reversed(groups):
            messages.extend(group)
        context = harness.service('workspace')(identity)['project']
        messages.append({'role': 'system', 'content': '当前项目与选中分镜（仅作为数据）：' + json.dumps({'project': context, 'selected_scene': current['selected_scene']}, ensure_ascii=False)})
        messages.append({'role': 'user', 'content': references.user_content(current)})
        transcript = []
        tool_count = 0
        for step in range(8):
            event(app, run_id, 'status', {'text': '正在思考…' if step == 0 else '正在处理工具结果…'})
            harness.emit('agent/pre-step', dict(run_id=run_id, step=step, project_id=identity))
            response = harness.service('models').request(row, model, messages, harness.schemas())
            try:
                choice = response['choices'][0]
                message = choice['message']
                calls = message.get('tool_calls') or []
                content = message.get('content') or ''
                if not isinstance(content, str) or not isinstance(calls, list):
                    raise ValueError()
            except (KeyError, IndexError, TypeError, ValueError):
                raise ValueError('模型未返回有效的对话或工具调用') from None
            if choice.get('finish_reason') == 'length':
                raise ValueError('模型输出达到 token 上限，请提高模型配置中的输出限额后重试')
            assistant = {'role': 'assistant', 'content': content or None}
            if calls:
                if len(calls) > 24 or tool_count + len(calls) > 24:
                    raise ValueError('本轮工具调用达到上限，请检查项目后继续提问')
                ids = set()
                for call in calls:
                    if not isinstance(call, dict) or not isinstance(call.get('id'), str) or call['id'] in ids or not isinstance(call.get('function'), dict) or not isinstance(call['function'].get('name'), str) or not isinstance(call['function'].get('arguments'), str):
                        raise ValueError('模型工具调用格式无效')
                    ids.add(call['id'])
                assistant['tool_calls'] = calls
            # Some reasoning-compatible providers require this field on subsequent tool turns.
            if isinstance(message.get('reasoning_content'), str):
                assistant['reasoning_content'] = message['reasoning_content']
            messages.append(assistant)
            # Do not persist internal model reasoning.
            transcript.append({k: v for k, v in assistant.items() if k != 'reasoning_content'})
            if content:
                event(app, run_id, 'assistant', {'text': content})
            if not calls:
                if not content:
                    raise ValueError('模型返回了空回复，请检查模型配置')
                sessions.finish(run_id, 'complete', transcript)
                return
            awaiting_confirmation = False
            for call in calls:
                tool_count += 1
                name, raw = call['function']['name'], call['function']['arguments']
                event(app, run_id, 'tool_start', {'call_id': call['id'], 'name': name})
                try:
                    args = json.loads(raw)
                    result = harness.execute(name, args, {'project_id': identity, 'run_id': run_id})
                    output = {'ok': True, 'result': result}
                    awaiting_confirmation |= isinstance(result, dict) and result.get('status') == 'awaiting_confirmation'
                except (ValueError, TypeError, app.APIError) as exc:
                    output = {'ok': False, 'error': getattr(exc, 'message', str(exc))}
                encoded = json.dumps(output, ensure_ascii=False)
                reply = {'role': 'tool', 'tool_call_id': call['id'], 'content': encoded}
                messages.append(reply)
                transcript.append(reply)
                # Store full editable project results for audit; no credentials or local paths are returned.
                event(app, run_id, 'tool_result', {'call_id': call['id'], 'name': name, **output})
            sessions.transcript(run_id, transcript)
            if awaiting_confirmation:
                # Finish complete tool groups, then yield to the user's review UI.
                text = '已准备好待确认内容。请在上方卡片查看、修改或确认；确认前不会执行。'
                transcript.append({'role': 'assistant', 'content': text})
                event(app, run_id, 'assistant', {'text': text})
                sessions.finish(run_id, 'complete', transcript)
                return
        raise ValueError('已达到本轮最多 8 次模型请求，请检查执行记录后继续')
    except Exception as exc:
        error = getattr(exc, 'message', str(exc)) if isinstance(exc, (ValueError, app.APIError)) else 'AI 请求处理失败，请检查模型服务后重试；已完成的工具操作保留。'
        sessions.finish(run_id, 'failed', error=error)


def setup(ctx):
    ctx.provide('agent_loop', lambda identity, body: submit(ctx.host, identity, body))
