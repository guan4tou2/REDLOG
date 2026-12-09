import ast, base64, time, types, pathlib, __future__
source=ast.parse(pathlib.Path('hooks/mitmproxy-addon.py').read_text(encoding='utf-8'))
method=next(n for n in source.body if isinstance(n,ast.ClassDef) and n.name=='RedLogAddon')
method.body=[n for n in method.body if isinstance(n,ast.FunctionDef) and n.name in ('responseheaders','error')]
destination=next(n for n in source.body if isinstance(n,ast.FunctionDef) and n.name=='_http_destination')
rows=[]
ns=dict(base64=base64,time=time,VERIFY_HOST='verify.invalid',VERBOSE=False,urlparse=__import__('urllib.parse',fromlist=['urlparse']).urlparse,
        _extract_all_headers=lambda headers: list(headers.items()),_send_to_redlog=lambda p:rows.append(p) or True)
exec(compile(ast.Module(body=[destination,method],type_ignores=[]),'<production-sse>','exec',flags=__future__.annotations.compiler_flag),ns)
flow=types.SimpleNamespace(
    id='flow-A',
    metadata={'redlog_identity':{'engagementId':'A'}},
    request=types.SimpleNamespace(host='sse.test',host_header='sse.test',pretty_host='sse.test',pretty_url='http://sse.test/events',method='GET',
                                  headers={'Host':'sse.test'}),
    client_conn=types.SimpleNamespace(sni=None),
    server_conn=types.SimpleNamespace(peername=('192.0.2.8',80),via=None),
    response=types.SimpleNamespace(headers={'content-type':'text/event-stream'},stream=False),
    error=None,
)
addon = ns['RedLogAddon']()
addon._request_times = {}
addon.responseheaders(flow)
chunk=('data: 中文😀\r\n\r\n'*10000).encode()
assert flow.response.stream(chunk)==chunk
assert len(rows)>1 and all(r['_identity']['engagementId']=='A' for r in rows)
assert all(r['data']['target_name']=='sse.test' and r['data']['server_addr']=='192.0.2.8' and r['data']['server_addr_via']=='direct' for r in rows)
assert b''.join(base64.b64decode(r['data']['response_body']['data']) for r in rows)==chunk
assert all(r['data']['response_body']['size']<=65536 for r in rows)
assert not flow.metadata['redlog_stream']['ended'], 'persist before response ends'
assert [r['data']['seq'] for r in rows]==list(range(1,len(rows)+1))
flow.response.stream(b'')
assert flow.metadata['redlog_stream']['ended']
# Preserve another addon transform; never mutate forwarded bytes or headers.
old=lambda b:b
flow.response.stream=old
addon.responseheaders(flow)
assert flow.response.stream is old
flow.error='connection closed'
addon.error(flow)
failure=rows[-1]['data']
assert failure['subtype']=='http_error' and failure['server_addr_via']=='direct' and failure['server_addr']=='192.0.2.8'
flow.server_conn.via=('http', ('192.0.2.8',80))
addon.error(flow)
failure=rows[-1]['data']
assert failure['server_addr_via']=='upstream' and 'server_addr' not in failure
print('SSE bounded live byte preservation passed')

ns['hashlib'] = __import__('hashlib')
helpers = [n for n in source.body if isinstance(n,ast.FunctionDef) and n.name in ('_capture_body','_is_text_content')]
constants = [n for n in source.body if isinstance(n,ast.Assign) and any(isinstance(t,ast.Name) and t.id=='TEXT_CONTENT_TYPES' for t in n.targets)]
exec(compile(ast.Module(body=constants+helpers,type_ignores=[]),'<production-bodies>','exec',flags=__future__.annotations.compiler_flag),ns)
prefix = '中文'.encode()[:2]
body = ns['_capture_body']('中文'.encode(),'text/plain',2)
assert body['encoding']=='base64' and base64.b64decode(body['data'])==prefix
assert body['sha256']==ns['hashlib'].sha256(prefix).hexdigest() and body['truncated']
