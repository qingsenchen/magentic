"""True upstream SSE delivery, fragmented tools and durable partial replies."""
import contextlib
import io
import json
from http.server import BaseHTTPRequestHandler,ThreadingHTTPServer
from pathlib import Path
import sqlite3
import tempfile
import threading
from types import SimpleNamespace
import unittest

from studio import model_config,usage
from studio.plugins.models import Models
from studio.plugins import sessions


def packet(value):return ('data: '+json.dumps(value,ensure_ascii=False)+'\n\n').encode()


class StreamingTest(unittest.TestCase):
    def test_fragments_tools_usage_and_reasoning_are_not_public_deltas(self):
        chunks=[{'choices':[{'delta':{'reasoning_content':'private'}}]},
                {'choices':[{'delta':{'content':'你好','tool_calls':[{'index':0,'id':'tool-1','function':{'name':'rename_','arguments':'{"name":'}}]}}]},
                {'choices':[{'delta':{'tool_calls':[{'index':0,'function':{'name':'project','arguments':'"片名","revision":0}'}}]},'finish_reason':'tool_calls'}]},
                {'choices':[],'usage':{'prompt_tokens':4,'completion_tokens':3}}]
        received=[]
        result=model_config.read_stream(io.BytesIO(b''.join(map(packet,chunks))+b'data: [DONE]\n\n'),received.append)
        self.assertEqual(received,['你好'])
        call=result['choices'][0]['message']['tool_calls'][0]
        self.assertEqual(call['function']['name'],'rename_project')
        self.assertEqual(json.loads(call['function']['arguments']),{'name':'片名','revision':0})
        self.assertEqual(result['usage']['prompt_tokens'],4)

    def test_interrupted_stream_preserves_delta_but_never_returns_executable_tools(self):
        received=[]
        data=packet({'choices':[{'delta':{'content':'已收到部分内容'}}]})
        with self.assertRaisesRegex(ValueError,'中断'):model_config.read_stream(io.BytesIO(data),received.append)
        self.assertEqual(received,['已收到部分内容'])

    def test_remote_delivers_first_text_before_upstream_finishes(self):
        released=threading.Event();arrived=threading.Event();result=[];errors=[]
        class Handler(BaseHTTPRequestHandler):
            def log_message(self,*_):pass
            def do_POST(self):
                body=json.loads(self.rfile.read(int(self.headers['Content-Length'])))
                if not body['stream']:raise AssertionError('Request must stream')
                self.send_response(200);self.send_header('Content-Type','text/event-stream');self.end_headers()
                self.wfile.write(packet({'choices':[{'delta':{'content':'第一段'}}]}));self.wfile.flush()
                released.wait(4)
                self.wfile.write(packet({'choices':[{'delta':{'content':'第二段'},'finish_reason':'stop'}]}))
                self.wfile.write(packet({'choices':[],'usage':{'prompt_tokens':4,'completion_tokens':3}})+b'data: [DONE]\n\n');self.wfile.flush()
        service=ThreadingHTTPServer(('127.0.0.1',0),Handler)
        threading.Thread(target=service.serve_forever,daemon=True).start()
        with tempfile.TemporaryDirectory() as temp:
            data=Path(temp)
            with sqlite3.connect(data/'studio.sqlite3') as con:usage.initialize(con)
            models=Models(SimpleNamespace(DATA=data))
            row={'id':'mock','key_ref':None,'config':json.dumps({'enabled':True,'name':'Mock','base_url':f'http://127.0.0.1:{service.server_port}/v1'})}
            def run():
                try:result.append(models.request(row,{'model_name':'mock','max_output_tokens':64},[],[],on_delta=lambda text:arrived.set()))
                except Exception as error:errors.append(error)
            worker=threading.Thread(target=run);worker.start()
            try:
                self.assertTrue(arrived.wait(2),'No text until completion')
                self.assertTrue(worker.is_alive(),'Upstream should still be open')
            finally:released.set();worker.join(4);service.shutdown();service.server_close()
            self.assertEqual(errors,[])
            self.assertEqual(result[0]['choices'][0]['message']['content'],'第一段第二段')
            with sqlite3.connect(data/'studio.sqlite3') as con:
                self.assertEqual(con.execute('SELECT status,input_tokens,output_tokens FROM inference_usage').fetchone(),('complete',4,3))

    def test_history_combines_partial_text_without_duplicate_final(self):
        with sqlite3.connect(':memory:') as con:
            con.row_factory=sqlite3.Row;sessions.initialize(con)
            con.execute("INSERT INTO chat_runs(id,project_id,status,user_text,agent_role,model_label,created) VALUES('run','p','running','test','planner','mock',0)")
            for kind,content in [('assistant_delta',{'message_id':'m','text':'第'}),('assistant_delta',{'message_id':'m','text':'一段'})]:
                con.execute('INSERT INTO chat_events(run_id,kind,content,created) VALUES(?,?,?,0)',('run',kind,json.dumps(content)))
            first=sessions.history(con,'p')['runs'][0]['events']
            self.assertEqual(len(first),1);self.assertEqual(first[0]['content']['text'],'第一段');self.assertTrue(first[0]['content']['streaming'])
            con.execute('INSERT INTO chat_events(run_id,kind,content,created) VALUES(?,?,?,0)',('run','assistant',json.dumps({'message_id':'m','text':'第一段完成'})))
            con.execute("UPDATE chat_runs SET status='complete'")
            final=sessions.history(con,'p')['runs'][0]['events']
            self.assertEqual(len(final),1);self.assertEqual(final[0]['content']['text'],'第一段完成');self.assertFalse(final[0]['content']['streaming'])
