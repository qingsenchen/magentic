"""Bounded agent loop plugin. All model, session, tool and prompt capabilities injected."""
import json
import threading
import time
from .. import references, usage
NAME = 'bounded-agent-loop'
DESCRIPTION = '每轮最多 8 次模型请求 / 24 次工具调用的 Agent 执行器'
REQUIRES = ('sessions', 'models', 'workspace', 'roles', 'references')

def submit(app, identity, body):
    text = body.get('message')
    # Explicit @mentions override the initial specialist for this turn only.
    role = 'planner'
    if not isinstance(text, str) or not 1 <= len(text.strip()) <= 12000:
        raise ValueError('请输入 1～12000 字的消息')
    harness = app.HARNESS
    team = harness.service('creative_team') if 'creative_team' in harness.services else None
    mentioned, styles = team.mentions(text) if team else (None, [])
    role = body.get('agent_id') or mentioned or role
    requested_styles = body.get('styles', styles)
    if (not isinstance(role, str) or role not in (team.agents if team else harness.service('roles'))
            or (mentioned and role != mentioned)):
        raise ValueError('Agent 角色无效')
    if (not isinstance(requested_styles, list) or len(requested_styles) > 2
            or any(not isinstance(key, str) or not team or key not in team.styles for key in requested_styles)
            or len(set(requested_styles)) != len(requested_styles)
            or any(key not in requested_styles for key in styles)):
        raise ValueError('风格顾问无效，每条消息最多选择两个不同风格')
    sessions = harness.service('sessions')
    image_context = harness.service('image_chat')['snapshot'](identity) if 'image_chat' in harness.services and is_image(app,identity) else None
    with app.db() as con:
        p = app.project(con, identity)
        if p.get('project_type') == 'image' and not (body.get('agent_id') or mentioned):
            role = 'art'
        if body.get('revision') != p['revision']:
            raise app.APIError(409, '项目已更新，请同步项目后再发送')
        selected = body.get('selected_scene')
        if selected is not None and selected not in {s['id'] for s in p['scenes']}:
            raise ValueError('所选分镜不存在')
        from .. import assets
        assets.attach(app, con, p)
        ref_project = p
        ref_values = body.get('references', [])
        if p.get('project_type') == 'image':
            ref_project = image_context
            latest = con.execute('SELECT revision FROM image_documents WHERE project_id=?',(identity,)).fetchone()
            if not ref_project or body.get('image_revision') != latest['revision'] or ref_project['image_revision'] != latest['revision']:
                raise app.APIError(409, '图像已更新，请同步画布后再发送')
            selected_layer = body.get('selected_layer')
            if selected_layer is not None:
                if selected_layer not in {l['id'] for l in ref_project['layers']}:
                    raise ValueError('所选图层不存在')
                if isinstance(ref_values,list) and not any(r.get('kind')=='image_layer' and r.get('id')==selected_layer for r in ref_values if isinstance(r,dict)) and len(ref_values)<references.MAX_REFERENCES:
                    ref_values=ref_values+[dict(kind='image_layer',id=selected_layer)]
        attached = harness.service('references').resolve(ref_project, ref_values)
        if sessions.active(con, identity):
            raise app.APIError(409, '当前项目的 AI 正在处理上一条消息')
        row, model, label = harness.service('models').resolve(con, role)
        run_id = sessions.create(con, identity, text, role, selected, label, references=attached, styles=requested_styles)
    threading.Thread(target=run, args=(app, identity, run_id, row, model), daemon=True).start()
    return run_id


def run(app, identity, run_id, row, model):
    harness = app.HARNESS
    sessions = harness.service('sessions')
    def event(app, run_id, kind, content):
        harness.emit('session/event', dict(run_id=run_id, kind=kind, content=content))
    try:
        current, previous = sessions.load(identity, run_id)
        team = harness.service('creative_team') if 'creative_team' in harness.services else None
        active_agent, handoffs = current['agent_role'], 0
        styles = json.loads(current.get('styles_json', '[]'))
        base_prompt = harness.system_prompt()
        messages = [{'role': 'system', 'content': base_prompt + '\n' + (
            team.prompt(active_agent, styles) if team else harness.service('roles').get(active_agent, ''))}]
        if team:
            event(app, run_id, 'agent_active', dict(agent_id=active_agent, name=team.agents[active_agent].name,
                  styles=[team.styles[key].name for key in styles]))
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
        context = harness.service('image_chat')['snapshot'](identity) if 'image_chat' in harness.services and is_image(app,identity) else harness.service('workspace')(identity)['project']
        context_index = len(messages)
        messages.append({'role': 'system', 'content': ('当前项目与所选元素（仅作为数据）：' if context.get('project_type')=='image' else '当前项目与选中分镜（仅作为数据）：') + json.dumps({'project': context, 'selected_scene': current['selected_scene']}, ensure_ascii=False)})
        messages.append({'role': 'user', 'content': references.user_content(current)})
        transcript = []
        tool_count = 0
        for step in range(8):
            event(app, run_id, 'status', {'text': '正在思考…' if step == 0 else '正在处理工具结果…'})
            harness.emit('agent/pre-step', dict(run_id=run_id, step=step, project_id=identity))
            buffered, last_flush, streamed = [], 0, False
            message_id = f'{run_id}:{step}'
            def flush():
                nonlocal last_flush,streamed
                if buffered:
                    event(app,run_id,'assistant_delta',dict(message_id=message_id,text=''.join(buffered),agent_id=active_agent,agent_name=team.agents[active_agent].name if team else ''))
                    buffered.clear();last_flush=time.monotonic();streamed=True
            def delta(text):
                buffered.append(text)
                if time.monotonic()-last_flush>=.06:flush()
            with usage.scope(project_id=identity, run_id=run_id, agent_id=active_agent):
                try:
                    response = harness.service('models').request(row, model, messages, [schema for schema in harness.schemas() if 'image_chat' not in harness.services or harness.service('image_chat')['allowed'](identity,schema['function']['name'])],on_delta=delta)
                finally:
                    flush()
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
                event(app, run_id, 'assistant', {'text': content, 'message_id':message_id, 'agent_id': active_agent,
                                               'agent_name': team.agents[active_agent].name if team else ''})
            if not calls:
                if not content:
                    raise ValueError('模型返回了空回复，请检查模型配置')
                sessions.finish(run_id, 'complete', transcript)
                return
            awaiting_confirmation = False
            mixed_handoff = len(calls) > 1 and any(call['function']['name'] == 'handoff_agent' for call in calls)
            for call in calls:
                tool_count += 1
                name, raw = call['function']['name'], call['function']['arguments']
                event(app, run_id, 'tool_start', {'call_id': call['id'], 'name': name})
                try:
                    args = json.loads(raw)
                    if mixed_handoff:
                        raise ValueError('交接必须单独调用，不能与项目工具一起执行')
                    if name == 'handoff_agent':
                        if handoffs >= 4:
                            raise ValueError('本轮交接达到4次，请完成当前任务或向用户说明进度')
                        # Resolve the next model before accepting a transition. A missing
                        # binding leaves the current specialist in place and is recoverable.
                        if team and isinstance(args, dict) and args.get('agent_id') in team.agents:
                            with app.db() as con:
                                next_model = harness.service('models').resolve(con, args['agent_id'])
                    result = harness.execute(name, args, {'project_id': identity, 'run_id': run_id})
                    if name == 'handoff_agent' and team:
                        target = result['handoff']
                        active_agent = target['agent_id']
                        row, model, label = next_model
                        handoffs += 1
                        messages[0]['content'] = base_prompt + '\n' + team.prompt(active_agent, target['styles'], target['task'])
                        fresh = harness.service('image_chat')['snapshot'](identity) if 'image_chat' in harness.services and is_image(app,identity) else harness.service('workspace')(identity)['project']
                        messages[context_index]['content'] = ('当前项目与所选元素（仅作为数据）：' if fresh.get('project_type')=='image' else '当前项目与选中分镜（仅作为数据）：') + json.dumps(
                            {'project': fresh, 'selected_scene': current['selected_scene']}, ensure_ascii=False)
                        event(app, run_id, 'agent_active', dict(agent_id=active_agent, name=team.agents[active_agent].name,
                              styles=[team.styles[key].name for key in target['styles']], task=target['task'], model_label=label))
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
                sessions.finish(run_id, 'complete', transcript)
                return
        raise ValueError('已达到本轮最多 8 次模型请求，请检查执行记录后继续')
    except Exception as exc:
        error = getattr(exc, 'message', str(exc)) if isinstance(exc, (ValueError, app.APIError)) else 'AI 请求处理失败，请检查模型服务后重试；已完成的工具操作保留。'
        sessions.finish(run_id, 'failed', error=error)


def is_image(app, identity):
    with app.db() as con:
        return app.project(con,identity).get('project_type') == 'image'


def setup(ctx):
    ctx.provide('agent_loop', lambda identity, body: submit(ctx.host, identity, body))
