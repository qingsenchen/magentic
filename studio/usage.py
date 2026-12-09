"""Durable inference ledger. Never stores prompts, credentials, URLs or bodies.

One row represents one upstream request or one media generation attempt, not a
chat turn. Nullable counters distinguish missing provider data from a real zero.
"""
from contextlib import contextmanager
from contextvars import ContextVar
import json
import math
from pathlib import Path
import sqlite3
import time
import uuid

_context = ContextVar('inference_usage_context', default={})
COUNTERS = ('input_tokens', 'output_tokens', 'total_tokens', 'cached_tokens',
            'cache_write_tokens', 'uncached_tokens', 'reasoning_tokens',
            'input_audio_seconds', 'output_audio_seconds', 'input_video_seconds', 'output_video_seconds')


def initialize(con):
    con.executescript('''
    CREATE TABLE IF NOT EXISTS inference_usage(
      id TEXT PRIMARY KEY, source TEXT NOT NULL, kind TEXT NOT NULL,
      provider_id TEXT, provider_name TEXT NOT NULL, model TEXT, operation TEXT,
      project_id TEXT, run_id TEXT, agent_id TEXT, job_id TEXT UNIQUE,
      status TEXT NOT NULL, started REAL NOT NULL, finished REAL, latency_ms INTEGER,
      http_status INTEGER, error_code TEXT,
      input_tokens INTEGER, output_tokens INTEGER, total_tokens INTEGER,
      cached_tokens INTEGER, cache_write_tokens INTEGER, uncached_tokens INTEGER,
      reasoning_tokens INTEGER, input_audio_seconds REAL, output_audio_seconds REAL,
      input_video_seconds REAL, output_video_seconds REAL);
    CREATE INDEX IF NOT EXISTS usage_started ON inference_usage(started DESC, id);
    CREATE INDEX IF NOT EXISTS usage_project ON inference_usage(project_id, started);
    ''')


@contextmanager
def scope(**values):
    token = _context.set({**_context.get(), **values})
    try:
        yield
    finally:
        _context.reset(token)


@contextmanager
def connect(data):
    con = sqlite3.connect(Path(data) / 'studio.sqlite3', timeout=30)
    con.row_factory = sqlite3.Row
    try:
        with con:
            yield con
    finally:
        con.close()


def begin(data, *, source, kind, provider_name, provider_id=None, model=None,
          operation=None, job_id=None, started=None, **context):
    values = {**_context.get(), **context}
    identity = uuid.uuid4().hex
    with connect(data) as con:
        con.execute('''INSERT OR IGNORE INTO inference_usage
            (id,source,kind,provider_id,provider_name,model,operation,project_id,run_id,agent_id,job_id,status,started)
            VALUES(?,?,?,?,?,?,?,?,?,?,?,'running',?)''',
            (identity, source, kind, provider_id, provider_name, model, operation,
             values.get('project_id'), values.get('run_id'), values.get('agent_id'), job_id,
             started if started is not None else time.time()))
        if job_id:
            identity = con.execute('SELECT id FROM inference_usage WHERE job_id=?', (job_id,)).fetchone()['id']
    return identity


def number(value, integer=False):
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    if value < 0 or value > 10**15 or not math.isfinite(value) or (integer and int(value) != value):
        return None
    return int(value) if integer else float(value)


def extract(response):
    """Normalize OpenAI-compatible and DeepSeek counters without double counting.

    Cache hits are a subset of prompt tokens. Never infer cache misses if the
    provider omitted hit information. Preserve returned totals and reasoning.
    """
    raw = response.get('usage') if isinstance(response, dict) else None
    if not isinstance(raw, dict):
        return {}
    def first(*values):
        return next((v for v in values if v is not None), None)
    details = raw.get('prompt_tokens_details') or raw.get('input_tokens_details') or {}
    output_details = raw.get('completion_tokens_details') or raw.get('output_tokens_details') or {}
    if not isinstance(details, dict): details = {}
    if not isinstance(output_details, dict): output_details = {}
    result = dict(
        input_tokens=number(first(raw.get('prompt_tokens'), raw.get('input_tokens')), True),
        output_tokens=number(first(raw.get('completion_tokens'), raw.get('output_tokens')), True),
        total_tokens=number(raw.get('total_tokens'), True),
        cached_tokens=number(first(details.get('cached_tokens'), raw.get('prompt_cache_hit_tokens'), raw.get('cache_read_input_tokens')), True),
        cache_write_tokens=number(raw.get('cache_creation_input_tokens'), True),
        uncached_tokens=number(raw.get('prompt_cache_miss_tokens'), True),
        reasoning_tokens=number(output_details.get('reasoning_tokens'), True),
    )
    if result['total_tokens'] is None and result['input_tokens'] is not None and result['output_tokens'] is not None:
        result['total_tokens'] = result['input_tokens'] + result['output_tokens']
    if result['uncached_tokens'] is None and result['input_tokens'] is not None and result['cached_tokens'] is not None:
        result['uncached_tokens'] = max(0, result['input_tokens'] - result['cached_tokens'])
    for key in COUNTERS[7:]:
        result[key] = number(raw.get(key))
    return result


def finish(data, identity, status, *, response=None, http_status=None, error_code=None, **metrics):
    values = extract(response)
    values.update({k: number(v, k.endswith('_tokens')) for k, v in metrics.items() if k in COUNTERS})
    now = time.time()
    with connect(data) as con:
        row = con.execute('SELECT started,status FROM inference_usage WHERE id=?', (identity,)).fetchone()
        if not row or row['status'] != 'running': return
        if status in ('queued', 'running'): return
        columns = ['status=?', 'finished=?', 'latency_ms=?', 'http_status=?', 'error_code=?']
        args = [status, now, max(0, round((now-row['started'])*1000)), http_status, error_code]
        for key, value in values.items():
            columns.append(key+'=?'); args.append(value)
        con.execute('UPDATE inference_usage SET '+','.join(columns)+' WHERE id=?', [*args, identity])


def recover(con):
    # Media workers may survive the server; run_job reattaches to their job rows.
    now = time.time()
    con.execute("UPDATE inference_usage SET status='interrupted',finished=?,latency_ms=CAST((?-started)*1000 AS INTEGER),error_code='server_restart' WHERE status='running' AND job_id IS NULL", (now, now))
    rows = con.execute('''SELECT u.id,j.status,j.kind,j.finished FROM inference_usage u JOIN jobs j ON j.id=u.job_id
        WHERE u.status='running' AND j.status IN ('complete','failed','cancelled')''').fetchall()
    for row in rows:
        fields = 'status=?,finished=?,latency_ms=CAST((?-started)*1000 AS INTEGER)'
        ended = row['finished'] or now
        args = [row['status'], ended, ended]
        if row['status'] == 'complete' and row['kind'] in ('speech', 'generate'):
            table = 'audio_assets' if row['kind'] == 'speech' else 'media'
            media = con.execute(f'SELECT duration FROM {table} WHERE id=(SELECT job_id FROM inference_usage WHERE id=?)', (row['id'],)).fetchone()
            if media:
                fields += ',output_'+('audio' if row['kind'] == 'speech' else 'video')+'_seconds=?'
                args.append(media['duration'])
        con.execute('UPDATE inference_usage SET '+fields+' WHERE id=?', [*args, row['id']])


def begin_job(app, job):
    if job['kind'] == 'image_edit':
        snapshot=json.loads(job['snapshot']);provider=snapshot['provider'];config=json.loads(provider['config'])
        return begin(app.DATA,source='api',kind='image',provider_name=config['name'],provider_id=provider['id'],model=snapshot['model_name'],operation=snapshot['operation'],job_id=job['id'],project_id=job['project_id'],started=job['started'] or time.time())
    if job['kind'] not in ('generate', 'speech', 'image'): return None
    snapshot = json.loads(job['snapshot'])
    profile = snapshot.get('local_model')
    remote = snapshot.get('remote_video')
    kind = {'generate': 'video', 'speech': 'audio', 'image': 'image'}[job['kind']]
    provider = app.SETTINGS['tts_provider'] if kind == 'audio' else app.SETTINGS['provider']
    source = 'api' if remote else 'local' if profile else 'demo' if provider == 'demo' else 'command'
    identity = begin(app.DATA, source=source, kind=kind, provider_name=remote.get('provider_name', 'Moark') if remote else profile['name'] if profile else provider,
                     provider_id=remote.get('provider_id') if remote else None,
                     model=remote['model'] if remote else profile['id'] if profile else provider, operation='generate', job_id=job['id'],
                     project_id=job['project_id'], started=job['started'] or time.time())
    if kind == 'audio' and number(snapshot.get('voice_duration')) is not None:
        with connect(app.DATA) as con:
            con.execute('UPDATE inference_usage SET input_audio_seconds=? WHERE id=?', (snapshot['voice_duration'], identity))
    return identity


def finish_job(app, identity, job_id):
    if not identity: return
    with app.db() as con:
        row = con.execute('SELECT status,kind FROM jobs WHERE id=?', (job_id,)).fetchone()
        duration = None
        if row['status'] == 'complete' and row['kind'] in ('generate', 'speech'):
            table = 'audio_assets' if row['kind'] == 'speech' else 'media'
            media = con.execute(f'SELECT duration FROM {table} WHERE id=?', (job_id,)).fetchone()
            duration = media['duration'] if media else None
    metrics = {}
    if duration is not None:
        metrics['output_audio_seconds' if row['kind'] == 'speech' else 'output_video_seconds'] = duration
    finish(app.DATA, identity, row['status'], error_code=None if row['status'] == 'complete' else 'generation_'+row['status'], **metrics)


def report(con, query):
    """Filtered summary and stable paginated detail, all from the same snapshot."""
    clauses, args = [], []
    for key, choices in (('source', ('api', 'local', 'command', 'demo')), ('kind', ('text', 'audio', 'video', 'image', 'request')),
                         ('status', ('running', 'complete', 'failed', 'cancelled', 'interrupted'))):
        value = query.get(key, [''])[0]
        if value:
            if value not in choices: raise ValueError('统计筛选条件无效')
            clauses.append(key+'=?'); args.append(value)
    for key in ('project_id', 'provider_id'):
        value = query.get(key, [''])[0]
        if value:
            if len(value) > 100: raise ValueError('统计筛选条件无效')
            clauses.append(key+'=?'); args.append(value)
    for key, sign in (('from', '>='), ('to', '<')):
        value = query.get(key, [''])[0]
        if value:
            stamp = number(float(value))
            if stamp is None: raise ValueError('统计时间范围无效')
            clauses.append('started'+sign+'?'); args.append(stamp)
    limit, offset = int(query.get('limit', ['50'])[0]), int(query.get('offset', ['0'])[0])
    if not 1 <= limit <= 200 or not 0 <= offset <= 2**63-1: raise ValueError('统计分页参数无效')
    where = (' WHERE '+' AND '.join(clauses)) if clauses else ''
    totals = ','.join(f'SUM({key}) AS {key},COUNT({key}) AS {key}_reported' for key in COUNTERS)
    summary = dict(con.execute(f'''SELECT COUNT(*) AS requests,
        SUM(CASE WHEN status='failed' THEN 1 ELSE 0 END) AS failed,
        SUM(CASE WHEN status='running' THEN 1 ELSE 0 END) AS running,
        SUM(CASE WHEN source='api' THEN 1 ELSE 0 END) AS api_requests,
        {totals},SUM(latency_ms) AS latency_ms FROM inference_usage{where}''', args).fetchone())
    cache = con.execute('SELECT SUM(cached_tokens),SUM(input_tokens) FROM inference_usage'+where+
                        (' AND ' if where else ' WHERE ')+'cached_tokens IS NOT NULL AND input_tokens IS NOT NULL', args).fetchone()
    summary['cache_hit_rate'] = cache[0]/cache[1] if cache[1] else None
    groups = [dict(row) for row in con.execute(f'''SELECT source,provider_id,provider_name,model,kind,COUNT(*) AS requests,
        SUM(input_tokens) AS input_tokens,SUM(output_tokens) AS output_tokens,SUM(cached_tokens) AS cached_tokens,
        SUM(output_audio_seconds) AS output_audio_seconds,SUM(output_video_seconds) AS output_video_seconds
        FROM inference_usage{where} GROUP BY source,provider_id,provider_name,model,kind ORDER BY requests DESC''', args)]
    rows = [dict(row) for row in con.execute('SELECT * FROM inference_usage'+where+' ORDER BY started DESC,id DESC LIMIT ? OFFSET ?', [*args, limit, offset])]
    return dict(summary=summary, groups=groups, records=rows, limit=limit, offset=offset)
