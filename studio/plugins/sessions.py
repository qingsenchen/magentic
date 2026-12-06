"""SQLite chat event log and transcript storage plugin."""
import json
import time
NAME = 'sqlite-sessions'
DESCRIPTION = '持久化对话、执行状态与工具事件'
REQUIRES = ()

def initialize(con):
    con.executescript('''
    CREATE TABLE IF NOT EXISTS chat_runs(
        id TEXT PRIMARY KEY, project_id TEXT NOT NULL, status TEXT NOT NULL,
        user_text TEXT NOT NULL, agent_role TEXT NOT NULL, selected_scene TEXT,
        model_label TEXT NOT NULL, messages TEXT NOT NULL DEFAULT '[]', error TEXT,
        created REAL NOT NULL, finished REAL);
    CREATE UNIQUE INDEX IF NOT EXISTS active_chat ON chat_runs(project_id) WHERE status='running';
    CREATE TABLE IF NOT EXISTS chat_events(
        seq INTEGER PRIMARY KEY AUTOINCREMENT, run_id TEXT NOT NULL, kind TEXT NOT NULL,
        content TEXT NOT NULL, created REAL NOT NULL);
    ''')
    if 'references_json' not in {row[1] for row in con.execute('PRAGMA table_info(chat_runs)')}:
        con.execute("ALTER TABLE chat_runs ADD COLUMN references_json TEXT NOT NULL DEFAULT '[]'")
    if 'styles_json' not in {row[1] for row in con.execute('PRAGMA table_info(chat_runs)')}:
        con.execute("ALTER TABLE chat_runs ADD COLUMN styles_json TEXT NOT NULL DEFAULT '[]'")


def recover(app):
    with app.db() as con:
        con.execute("UPDATE chat_runs SET status='interrupted',error='服务已重启；已完成的工具操作保留，请检查项目后继续提问。',finished=? WHERE status='running'", (time.time(),))


def history(con, identity):
    runs = []
    for row in con.execute('SELECT id,status,user_text,agent_role,selected_scene,model_label,error,created,finished,references_json FROM chat_runs WHERE project_id=? ORDER BY created DESC LIMIT 30', (identity,)):
        run = dict(row)
        run['references'] = json.loads(run.pop('references_json'))
        run['events'] = [dict(event) for event in con.execute('SELECT seq,kind,content,created FROM chat_events WHERE run_id=? ORDER BY seq', (row['id'],))]
        for event in run['events']:
            event['content'] = json.loads(event['content'])
        combined, streams = [], {}
        for event in run['events']:
            content = event['content']
            if event['kind'] == 'assistant_delta':
                key=content['message_id']
                if key not in streams:
                    streams[key]=dict(event,kind='assistant',content={**content,'text':'','streaming':run['status']=='running'})
                    combined.append(streams[key])
                streams[key]['content']['text']+=content['text']
            elif event['kind']=='assistant' and content.get('message_id') in streams:
                streams[content['message_id']]['content']={**content,'streaming':False}
            else:
                combined.append(event)
        run['events']=combined
        runs.append(run)
    return {'runs': list(reversed(runs))}


def event(app, run_id, kind, content):
    with app.db() as con:
        con.execute('INSERT INTO chat_events(run_id,kind,content,created) VALUES(?,?,?,?)',
                    (run_id, kind, json.dumps(content, ensure_ascii=False), time.time()))



class Sessions:
    def __init__(self, app):
        self.app = app
        with app.db() as con:
            initialize(con)
        recover(app)

    def history(self, con, identity):
        return history(con, identity)

    def event(self, run_id, kind, content):
        event(self.app, run_id, kind, content)

    def active(self, con, identity):
        return con.execute("SELECT 1 FROM chat_runs WHERE project_id=? AND status='running'", (identity,)).fetchone()

    def create(self, con, identity, text, role, selected, label, references=None, styles=None):
        run_id = self.app.uid()
        con.execute('INSERT INTO chat_runs(id,project_id,status,user_text,agent_role,selected_scene,model_label,created,references_json) VALUES(?,?,?,?,?,?,?,?,?)',
                    (run_id, identity, 'running', text.strip(), role, selected, label, time.time(), json.dumps(references or [], ensure_ascii=False)))
        con.execute('UPDATE chat_runs SET styles_json=? WHERE id=?', (json.dumps(styles or []), run_id))
        return run_id

    def load(self, identity, run_id):
        with self.app.db() as con:
            current = dict(con.execute('SELECT * FROM chat_runs WHERE id=?', (run_id,)).fetchone())
            previous = [dict(row) for row in con.execute("SELECT user_text,messages,references_json FROM chat_runs WHERE project_id=? AND status='complete' AND id!=? ORDER BY created DESC LIMIT 8", (identity, run_id))]
        return current, previous

    def transcript(self, run_id, messages):
        with self.app.db() as con:
            con.execute('UPDATE chat_runs SET messages=? WHERE id=?', (json.dumps(messages, ensure_ascii=False), run_id))

    def finish(self, run_id, status, messages=None, error=None):
        with self.app.db() as con:
            if messages is not None:
                con.execute('UPDATE chat_runs SET messages=? WHERE id=?', (json.dumps(messages, ensure_ascii=False), run_id))
            con.execute('UPDATE chat_runs SET status=?,error=?,finished=? WHERE id=?', (status, error, time.time(), run_id))


def setup(ctx):
    sessions = Sessions(ctx.host)
    ctx.provide('sessions', sessions)
    ctx.on('session/event', lambda data: sessions.event(data['run_id'], data['kind'], data['content']))
