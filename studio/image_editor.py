"""Versioned image documents and single-submission compatible Images API jobs."""
import base64
import binascii
import hashlib
import ipaddress
import json
import math
from pathlib import Path
import re
import secrets
import socket
import subprocess
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request

from . import model_config, moark_images, model_adapters

MAX_BYTES = 25 * 1024**2


def initialize(con):
    if 'project_type' not in {r[1] for r in con.execute('PRAGMA table_info(projects)')}:
        con.execute("ALTER TABLE projects ADD COLUMN project_type TEXT NOT NULL DEFAULT 'video'")
    migrate_library = not con.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='image_library'").fetchone()
    con.executescript('''
    CREATE TABLE IF NOT EXISTS image_library(file_id TEXT PRIMARY KEY,project_id TEXT NOT NULL,added REAL NOT NULL);
    CREATE TABLE IF NOT EXISTS image_documents(project_id TEXT PRIMARY KEY, revision INTEGER NOT NULL DEFAULT 0, document TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS image_files(id TEXT PRIMARY KEY,project_id TEXT NOT NULL,path TEXT NOT NULL,width INTEGER,height INTEGER,name TEXT,created REAL NOT NULL);
    CREATE TABLE IF NOT EXISTS image_ai_requests(job_id TEXT PRIMARY KEY,project_id TEXT NOT NULL,request_id TEXT NOT NULL,key_ref TEXT,UNIQUE(project_id,request_id));
    CREATE TABLE IF NOT EXISTS image_ai_outputs(job_id TEXT NOT NULL,file_id TEXT NOT NULL,position INTEGER NOT NULL,PRIMARY KEY(job_id,position));
    ''')
    if migrate_library:
        # Adopt existing layer sources and completed results, excluding old masks/snapshots.
        for row in con.execute('SELECT project_id,document FROM image_documents').fetchall():
            for layer in json.loads(row['document'])['layers']:
                if layer['type']=='image':
                    con.execute('INSERT OR IGNORE INTO image_library SELECT id,project_id,created FROM image_files WHERE id=? AND project_id=?',(layer['file_id'],row['project_id']))
        con.execute("INSERT OR IGNORE INTO image_library SELECT f.id,f.project_id,f.created FROM image_files f JOIN jobs j ON j.media_id=f.id AND j.project_id=f.project_id WHERE j.kind='image_edit' AND j.status='complete'")


def dimensions(width, height):
    if type(width) is not int or type(height) is not int or not 32 <= width <= 8192 or not 32 <= height <= 8192 or width * height > 32_000_000:
        raise ValueError('画布尺寸应为 32～8192 像素，总像素不超过 3200 万')
    return width, height


def blank(width=1536, height=1024):
    dimensions(width, height)
    return dict(width=width, height=height, background='#ffffff', layers=[])


def require_project(app, con, identity):
    p = app.project(con, identity)
    if p['project_type'] != 'image':
        raise ValueError('此项目不是图像项目')
    return p


def file_row(con, project_id, identity):
    if not isinstance(identity,str) or not re.fullmatch(r'[a-f0-9]{32}',identity):
        raise ValueError('图片编号无效')
    row = con.execute('SELECT * FROM image_files WHERE id=? AND project_id=?', (identity, project_id)).fetchone()
    if not row:
        raise ValueError('图片不属于当前项目')
    return dict(row)


def public_file(row):
    return {key:row[key] for key in ('id','width','height','name')}


def task_images(con, pid, task):
    rows=con.execute('SELECT file_id FROM image_ai_outputs WHERE job_id=? ORDER BY position',(task['id'],)).fetchall()
    ids=[row['file_id'] for row in rows] or ([task['media_id']] if task['media_id'] else [])
    return [public_file(file_row(con,pid,identity)) for identity in ids]


def validate(con, pid, raw):
    if not isinstance(raw, dict) or set(raw) != {'width','height','background','layers'}:
        raise ValueError('图像文档格式无效')
    dimensions(raw['width'], raw['height'])
    if raw['background'] != 'transparent' and not re.fullmatch(r'#[a-fA-F0-9]{6}', str(raw['background'])):
        raise ValueError('画布背景无效')
    layers = raw['layers']
    if not isinstance(layers, list) or len(layers) > 100:
        raise ValueError('每个图像项目最多 100 个图层')
    ids, points = set(), 0
    for layer in layers:
        if not isinstance(layer, dict) or layer.get('type') not in ('image','text','paint'):
            raise ValueError('图层格式无效')
        identity = layer.get('id')
        if not isinstance(identity, str) or not re.fullmatch(r'[a-zA-Z0-9-]{1,64}', identity) or identity in ids:
            raise ValueError('图层编号无效或重复')
        ids.add(identity)
        if not isinstance(layer.get('name'), str) or len(layer['name']) > 100 or type(layer.get('visible')) is not bool:
            raise ValueError('图层名称或可见性无效')
        for key, low, high in [('x',-32768,32768),('y',-32768,32768),('width',1,32768),('height',1,32768),('angle',-36000,36000),('opacity',0,1),('brightness',0,300),('contrast',0,300),('saturation',0,300)]:
            n = layer.get(key)
            if type(n) not in (int,float) or not math.isfinite(n) or not low <= n <= high:
                raise ValueError('图层参数无效：' + key)
        if type(layer.get('flipX')) is not bool or type(layer.get('flipY')) is not bool:
            raise ValueError('翻转参数无效')
        if layer['type'] == 'image':
            file_row(con, pid, layer.get('file_id'))
        if layer['type'] == 'text':
            if not isinstance(layer.get('text'), str) or len(layer['text']) > 10000 or layer.get('font') not in ('sans-serif','serif','monospace'):
                raise ValueError('文字图层无效')
            if type(layer.get('fontSize')) not in (int,float) or not 1 <= layer['fontSize'] <= 1000:
                raise ValueError('字号无效')
            if not re.fullmatch(r'#[a-fA-F0-9]{6}', str(layer.get('color'))):
                raise ValueError('文字颜色无效')
        if layer['type'] == 'paint':
            if not isinstance(layer.get('strokes'),list) or len(layer['strokes']) > 1000:
                raise ValueError('笔画数量超限')
            for stroke in layer['strokes']:
                if not isinstance(stroke,dict) or not re.fullmatch(r'#[a-fA-F0-9]{6}', str(stroke.get('color'))) or type(stroke.get('size')) not in (int,float) or not 1 <= stroke['size'] <= 1000:
                    raise ValueError('笔画格式无效')
                if not isinstance(stroke.get('points'),list):
                    raise ValueError('笔画坐标无效')
                points += len(stroke['points'])
                if points > 80000:
                    raise ValueError('笔画点数超限，请合并绘画图层')
                for point in stroke['points']:
                    if not isinstance(point,list) or len(point) != 2 or any(type(n) not in (int,float) or not math.isfinite(n) or abs(n) > 65536 for n in point):
                        raise ValueError('笔画坐标无效')
        for key in ('sourceWidth','sourceHeight'):
            if key in layer and (type(layer[key]) not in (int,float) or not math.isfinite(layer[key]) or not 1 <= layer[key] <= 32768):
                raise ValueError('图层原始尺寸无效')
    return raw


def document(app, pid):
    with app.db() as con:
        require_project(app, con, pid)
        row = con.execute('SELECT * FROM image_documents WHERE project_id=?', (pid,)).fetchone()
        if not row:
            value = blank()
            con.execute('INSERT INTO image_documents VALUES(?,0,?)',(pid,json.dumps(value)))
            result = dict(revision=0, document=value)
        else:
            result = dict(revision=row['revision'], document=json.loads(row['document']))
        result['tasks'] = []
        for task in con.execute("SELECT id,status,error,media_id FROM jobs WHERE project_id=? AND kind='image_edit' ORDER BY created DESC LIMIT 20",(pid,)):
            item=dict(task)
            if task['media_id']:
                item['images']=task_images(con,pid,task)
                item['image']=item['images'][0]
            result['tasks'].append(item)
        return result


def save(app, pid, body):
    with app.db() as con:
        require_project(app, con, pid)
        row = con.execute('SELECT revision FROM image_documents WHERE project_id=?', (pid,)).fetchone()
        if not row or body.get('revision') != row['revision']:
            raise app.APIError(409, '图像项目已更新，请重新打开；当前编辑仍保留')
        value = validate(con,pid,body.get('document'))
        con.execute('UPDATE image_documents SET revision=revision+1,document=? WHERE project_id=?',(json.dumps(value,ensure_ascii=False),pid))
        con.execute('UPDATE projects SET updated=? WHERE id=?',(time.time(),pid))
        return dict(revision=row['revision']+1)


def canonical(source, destination):
    probe = json.loads(subprocess.check_output(['ffprobe','-v','error','-show_streams','-of','json',str(source)],timeout=20))
    streams = probe.get('streams',[])
    stream = next((s for s in streams if s.get('codec_type') == 'video'), {})
    if stream.get('codec_name') not in ('png','mjpeg','webp','bmp','tiff'):
        raise ValueError('请使用 PNG、JPEG、WebP、BMP 或 TIFF 图片')
    width,height=dimensions(stream.get('width'),stream.get('height'))
    subprocess.run(['ffmpeg','-y','-v','error','-i',str(source),'-frames:v','1','-map_metadata','-1','-threads','1',str(destination)],capture_output=True,check=True,timeout=45)
    return width,height


def register(app,pid,path,width,height,name,identity=None,material=True):
    identity=identity or app.uid()
    with app.db() as con:
        require_project(app,con,pid)
        con.execute('INSERT OR IGNORE INTO image_files VALUES(?,?,?,?,?,?,?)',(identity,pid,str(path),width,height,name[:100],time.time()))
        if material:
            con.execute('INSERT OR IGNORE INTO image_library VALUES(?,?,?)',(identity,pid,time.time()))
    return dict(id=identity,width=width,height=height,name=name[:100])


def upload(handler,app,pid):
    handler.check_origin()
    with app.db() as con:
        require_project(app,con,pid)
    purpose=handler.headers.get('X-Image-Purpose','material')
    if purpose not in ('material','canvas','mask'):raise ValueError('图片用途无效')
    size=int(handler.headers.get('Content-Length','0'))
    if not 0 < size <= MAX_BYTES:
        raise ValueError('图片大小应在 25 MB 以内')
    folder=app.DATA/'image-files';folder.mkdir(exist_ok=True)
    target=folder/(app.uid()+'.png')
    try:
        with tempfile.TemporaryDirectory() as temp:
            source=Path(temp)/'input'
            with source.open('wb') as out:
                remaining=size
                while remaining:
                    chunk=handler.rfile.read(min(remaining,1024**2))
                    if not chunk: raise ValueError('图片上传中断')
                    out.write(chunk);remaining-=len(chunk)
            width,height=canonical(source,target)
            if target.stat().st_size>MAX_BYTES:raise ValueError('图片转换为 PNG 后超过 25 MB，请缩小后导入')
        name=Path(urllib.parse.unquote(handler.headers.get('X-File-Name','图片'))).stem[:100] or '图片'
        return register(app,pid,target,width,height,name,material=purpose=='material')
    except BaseException:
        target.unlink(missing_ok=True)
        raise


def library(app,pid):
    with app.db() as con:
        require_project(app,con,pid)
        return dict(files=[public_file(dict(row)) for row in con.execute('SELECT f.* FROM image_files f JOIN image_library l ON l.file_id=f.id AND l.project_id=f.project_id WHERE f.project_id=? ORDER BY l.added DESC,f.id',(pid,))])


def remove_material(app,pid,identity):
    with app.db() as con:
        require_project(app,con,pid)
        file_row(con,pid,identity)
        con.execute('DELETE FROM image_library WHERE file_id=? AND project_id=?',(identity,pid))
    return dict(ok=True)


def models(app):
    with app.db() as con:
        config=model_config.list_config(con)
    return dict(models=[dict(provider_id=p['id'],model_alias=m['alias'],name=p['name']+' / '+m['model_name'],model=m['model_name'],
                             operations=list(model_adapters.require(p,m['model_name'],'image').operations))
                        for p in config['providers'] if p['enabled'] for m in p['available_models'] if m.get('kind')=='image'])


def save_provider(app,body):
    name=body.get('model_name')
    if not isinstance(name,str) or not name.strip() or len(name)>256:raise ValueError('请填写图像模型 ID')
    preset=body.get('preset','openai')
    model_adapters.require(dict(preset=preset),name,'image')
    with app.db() as con:
        settings=con.execute('SELECT config FROM agent_model_settings WHERE id=1').fetchone()['config']
        identity=model_config.save(con,app.DATA,dict(name=body.get('name') or 'Images API',preset=preset,base_url=body.get('base_url'),api_key=body.get('api_key',''),enabled=True,models=[dict(alias='image',kind='image',model_name=name.strip(),max_output_tokens=4096,is_reasoning=False)]))
        # Registering an image provider must not silently select it for chat.
        con.execute('UPDATE agent_model_settings SET config=? WHERE id=1',(settings,))
    return dict(provider_id=identity,model_alias='image')


def enqueue(app,pid,body):
    request_id=body.get('request_id')
    if not isinstance(request_id,str) or not re.fullmatch(r'[a-zA-Z0-9-]{1,64}',request_id):
        raise ValueError('请求编号无效')
    with app.db() as con:
        require_project(app,con,pid)
        prior=con.execute('SELECT job_id FROM image_ai_requests WHERE project_id=? AND request_id=?',(pid,request_id)).fetchone()
        if prior:return prior['job_id']
        if con.execute("SELECT 1 FROM jobs WHERE project_id=? AND kind='image_edit' AND status IN ('queued','running')",(pid,)).fetchone():
            raise ValueError('请等待当前图像任务完成')
        if body.get('confirmed') is not True:raise ValueError('请确认图像生成请求')
        prompt=body.get('prompt')
        operation=body.get('operation')
        if not isinstance(prompt,str) or len(prompt.strip()) > 8000 or (operation!='layers' and not prompt.strip()) or operation not in ('edit','inpaint','generate','layers'):
            raise ValueError('请填写提示词并选择有效操作')
        choice=model_config.valid_selection(con,body.get('model'),kind='image')
        if not choice:raise ValueError('请选择支持 Images API 的模型')
        provider=model_config.get_provider(con,choice['provider_id'])
        config=json.loads(provider['config'])
        model=next(m for m in model_config.models_for(config) if m['alias']==choice['model_alias'])
        adapter=model_adapters.require(config,model['model_name'],'image')
        if operation not in adapter.operations:
            raise ValueError('此模型不支持所选图像操作')
        if adapter.vendor=='moark' and len(prompt.strip())>2000:
            raise ValueError('Moark 图像提示词最多 2000 字')
        layer_count=body.get('layers',3)
        if operation=='layers' and (type(layer_count) is not int or not 2 <= layer_count <= 8):
            raise ValueError('分层数量应为 2～8')
        if not provider['key_ref'] and config.get('preset')!='local':
            raise ValueError('请先配置图像模型供应商密钥')
        source=file_row(con,pid,body.get('image_id')) if operation!='generate' else None
        mask=file_row(con,pid,body.get('mask_id')) if operation=='inpaint' else None
        if mask and (mask['width'],mask['height'])!=(source['width'],source['height']):
            raise ValueError('蒙版与图片尺寸必须一致')
        jid=app.uid();folder=app.DATA/'image-files';folder.mkdir(exist_ok=True)
        snapshot=dict(prompt=prompt.strip(),operation=operation,provider=provider,adapter_id=adapter.id,model_name=model['model_name'],image=source,mask=mask,layers=layer_count,
                      model_selection=dict(name=config['name']+' / '+model['alias'],source='api',kind='image'))
        con.execute('INSERT INTO image_ai_requests VALUES(?,?,?,?)',(jid,pid,request_id,provider['key_ref']))
        con.execute('INSERT INTO jobs(id,project_id,kind,status,snapshot,path,created) VALUES(?,?,?,\'queued\',?,?,?)',(jid,pid,'image_edit',json.dumps(snapshot),str(folder/(jid+'.png')),time.time()))
    app.WAKE.set()
    return jid


def result_bytes(value):
    if not isinstance(value,str):raise ValueError('图像结果无效')
    if value.startswith(('https://','http://')):
        url=urllib.parse.urlsplit(value)
        if url.scheme!='https' or not url.hostname or url.username or url.password:
            raise ValueError('图像下载地址无效')
        # Result URLs never receive the provider's Authorization header.
        addresses=socket.getaddrinfo(url.hostname,url.port or 443,type=socket.SOCK_STREAM)
        if not addresses or any(not ipaddress.ip_address(a[4][0]).is_global for a in addresses):
            raise ValueError('图像下载地址无效')
        with urllib.request.build_opener(model_config.NoRedirect()).open(
                urllib.request.Request(value,headers={'Accept':'image/*'}),timeout=90) as response:
            data=response.read(MAX_BYTES+1)
    else:
        if value.startswith('data:image/'):
            header,value=value.split(',',1)
            if not header.endswith(';base64'):raise ValueError('图像结果无效')
        try:data=base64.b64decode(value,validate=True)
        except (binascii.Error,ValueError):raise ValueError('图像结果编码无效') from None
    if not data or len(data)>MAX_BYTES:raise ValueError('生成图片大小应在 25 MB 以内')
    return data


def run_job(app,job):
    snapshot=json.loads(job['snapshot']);target=Path(job['path'])
    manifest=target.with_suffix('.results.json')
    layered=snapshot['operation']=='layers'
    cached=manifest.is_file() if layered else target.is_file()
    if job['started'] and not cached:
        raise ValueError('图像请求已发送，结果尚未确认；请先核查供应商记录，不要重复生成')
    if not cached:
        with app.db() as con:
            con.execute("UPDATE jobs SET status='running',started=? WHERE id=? AND status!='cancelled'",(time.time(),job['id']))
            if con.execute('SELECT status FROM jobs WHERE id=?',(job['id'],)).fetchone()['status']=='cancelled':return
        provider=snapshot['provider'];config=json.loads(provider['config'])
        headers={'Accept':'application/json'}
        adapter=model_adapters.get(snapshot['adapter_id']) if snapshot.get('adapter_id') else model_adapters.require(config,snapshot['model_name'],'image')
        if adapter.vendor=='moark':
            headers['X-Failover-Enabled']='true'
        key=model_config.read_key(app.DATA,provider)
        if key:headers['Authorization']='Bearer '+key
        endpoint,fields,layered=model_adapters.image_request(adapter,snapshot['operation'],snapshot['prompt'],snapshot['layers'])
        if snapshot['operation']=='generate':
            payload=json.dumps(fields).encode();headers['Content-Type']='application/json'
        else:
            boundary='Omni'+secrets.token_hex(16);parts=[]
            for name,value in fields.items():
                parts.append(f'--{boundary}\r\nContent-Disposition: form-data; name="{name}"\r\n\r\n{value}\r\n'.encode())
            for field,entry in [('image',snapshot['image']),('mask',snapshot['mask'])]:
                if entry:
                    parts.append(f'--{boundary}\r\nContent-Disposition: form-data; name="{field}"; filename="{field}.png"\r\nContent-Type: image/png\r\n\r\n'.encode()+Path(entry['path']).read_bytes()+b'\r\n')
            parts.append(f'--{boundary}--\r\n'.encode());payload=b''.join(parts);headers['Content-Type']='multipart/form-data; boundary='+boundary
        request=urllib.request.Request(config['base_url'].rstrip('/')+endpoint,data=payload,headers=headers)
        (app.DATA/'jobs'/(job['id']+'.log')).write_text('Images API: '+config['name']+' / '+snapshot['model_name']+'\n'+snapshot['operation']+'\n',encoding='utf-8')
        handlers=[model_config.NoRedirect()]
        if urllib.parse.urlsplit(config['base_url']).hostname in ('localhost','127.0.0.1','::1'):handlers.append(urllib.request.ProxyHandler({}))
        try:
            with urllib.request.build_opener(*handlers).open(request,timeout=180) as response:
                raw=response.read(160*1024**2+1)
            if len(raw)>160*1024**2:raise ValueError('图像接口响应过大')
            result=json.loads(raw)
            entries=result['images'] if layered else result['data'][:1]
            if not isinstance(entries,list) or not 1<=len(entries)<=16:raise ValueError('图像结果数量无效')
            with tempfile.TemporaryDirectory() as temp:
                outputs=[]
                for index,entry in enumerate(entries):
                    image=result_bytes(entry['image'] if layered else entry.get('b64_json') or entry['url'])
                    source=Path(temp)/'result';source.write_bytes(image)
                    identity=job['id'] if index==0 else hashlib.sha256(f'{job["id"]}:{index}'.encode()).hexdigest()[:32]
                    path=target.parent/(identity+'.png')
                    normalized=Path(temp)/(identity+'.png')
                    width,height=canonical(source,normalized)
                    if normalized.stat().st_size>MAX_BYTES:raise ValueError('生成图片转换为 PNG 后超过 25 MB')
                    # Copy through a sibling and atomically replace on the same volume.
                    staged=path.with_suffix('.tmp');staged.write_bytes(normalized.read_bytes());staged.replace(path)
                    outputs.append(dict(id=identity,path=str(path),width=width,height=height))
                staged=manifest.with_suffix('.tmp');staged.write_text(json.dumps(outputs),encoding='utf-8');staged.replace(manifest)
        except urllib.error.HTTPError as error:
            code=error.code;error.close()
            messages={401:'图像接口鉴权失败，请检查密钥',403:'图像接口无访问权限',404:'供应商未提供此 Images API，请选择支持图像编辑的模型',429:'图像接口额度不足或请求过于频繁'}
            raise ValueError(messages.get(code,f'图像接口返回 HTTP {code}，请核查供应商记录')) from None
        except (KeyError,IndexError,TypeError,UnicodeError,json.JSONDecodeError):
            raise ValueError('图像接口未返回有效图片，请检查所选模型和操作') from None
        except (TimeoutError,urllib.error.URLError):
            raise ValueError('图像接口连接中断或超时，请核查供应商记录后再决定是否重试') from None
    if manifest.is_file():
        outputs=json.loads(manifest.read_text(encoding='utf-8'))
    else:
        # Backwards compatibility for completed jobs created before multi-image results.
        width,height=canonical(target,target.with_suffix('.normalized.png'))
        target.with_suffix('.normalized.png').replace(target)
        outputs=[dict(id=job['id'],path=str(target),width=width,height=height)]
    with app.db() as con:
        if con.execute('SELECT status FROM jobs WHERE id=?',(job['id'],)).fetchone()['status']=='cancelled':return
    for index,output in enumerate(outputs):
        register(app,job['project_id'],Path(output['path']),output['width'],output['height'],
                 f'AI 图层 {index+1}' if layered else 'AI 图像',output['id'])
    with app.db() as con:
        for index,output in enumerate(outputs):
            con.execute('INSERT OR IGNORE INTO image_ai_outputs VALUES(?,?,?)',(job['id'],output['id'],index))
        con.execute("UPDATE jobs SET status='complete',finished=?,media_id=? WHERE id=? AND status!='cancelled'",(time.time(),job['id'],job['id']))


def dispatch(handler,app,method,path,body=None):
    if path=='/api/image-editor/moark' and method=='GET':
        with app.db() as con:handler.json_response(moark_images.public(con))
        return True
    if path=='/api/image-editor/moark' and method=='PUT' and body is not None:
        handler.json_response(moark_images.save(app,body));return True
    if path=='/api/image-editor/models' and method=='GET':
        handler.json_response(models(app));return True
    if path=='/api/image-editor/providers' and method=='POST' and body is not None:
        handler.json_response(save_provider(app,body),201);return True
    match=re.fullmatch(r'/api/projects/([a-f0-9]{32})/image-editor(?:/(upload|files|ai|library)(?:/([a-f0-9]{32}))?)?',path)
    if not match:return False
    pid,route,identity=match.groups()
    if route=='library' and method=='GET' and identity is None:handler.json_response(library(app,pid));return True
    if route=='library' and method=='POST' and identity and body and body.get('remove') is True:handler.json_response(remove_material(app,pid,identity));return True
    if route=='upload' and method=='POST':handler.json_response(upload(handler,app,pid),201);return True
    if method=='GET' and route=='files' and identity:
        with app.db() as con:
            require_project(app,con,pid);row=file_row(con,pid,identity)
        handler.serve_file(Path(row['path']), 'download' in urllib.parse.parse_qs(urllib.parse.urlsplit(handler.path).query));return True
    if method=='GET' and route=='ai' and identity:
        with app.db() as con:
            require_project(app,con,pid)
            row=con.execute("SELECT id,status,error,media_id FROM jobs WHERE id=? AND project_id=? AND kind='image_edit'",(identity,pid)).fetchone()
            if not row:raise ValueError('图像任务不存在')
            result=dict(row)
            if row['media_id']:
                result['images']=task_images(con,pid,row)
                result['image']=result['images'][0]
        handler.json_response(result);return True
    if method=='GET' and route is None:handler.json_response(document(app,pid));return True
    if body is None:return False
    if method=='POST' and route=='ai' and identity and body.get('cancel') is True:
        with app.db() as con:
            require_project(app,con,pid)
            con.execute("UPDATE jobs SET status='cancelled',finished=? WHERE id=? AND project_id=? AND kind='image_edit' AND status IN ('queued','running')",(time.time(),identity,pid))
        handler.json_response({'ok':True});return True
    if method=='PUT' and route is None:handler.json_response(save(app,pid,body));return True
    if method=='POST' and route=='ai' and identity is None:
        handler.json_response({'job_id':enqueue(app,pid,body)},202);return True
    raise app.APIError(405,'图像操作不支持此请求')
