import ast, json, pathlib, sys, threading, time, types, urllib.request, urllib.error
# #4 R09: the app saved the event, but its answer never reached the proxy
# before the POST timed out. Runs the production transport functions of the
# addon, without mitmproxy, against a real port the test controls:
#
#   mitm-response-timeout-check.py <port> <token> <home> <timeout-seconds>
#
# <home> gets `identity` and `pending/`. Both send paths are driven once:
# the queued one (`_send_to_redlog`, every HTTP flow) and the synchronous one
# (`_send_to_redlog_and_get_id`, DNS). The addon's own 5 s timeout is
# shortened to <timeout-seconds> so the test does not wait 5 s per send; the
# request bytes and the socket are urllib's own. Prints one JSON line: what
# each send returned and what the spool holds.
port, token, home, LIMIT = sys.argv[1], sys.argv[2], pathlib.Path(sys.argv[3]), float(sys.argv[4])
tree = ast.parse(pathlib.Path('hooks/mitmproxy-addon.py').read_text(encoding='utf-8'))
functions = {'_identity_matches_active', '_embed_identity', '_spool_payload', '_send_to_redlog', '_send_to_redlog_and_get_id',
             '_write_spool_record', '_note_refusal', '_note_switch_refusal', '_flush_gaps', '_declared_body_bytes',
             '_gap_record', '_save_gaps', '_inflight_key', '_write_inflight_marker', '_inflight_admit', '_inflight_begin', '_inflight_end'}
assigns = {'_GAP_FLUSH_MS', '_GAP_WINDOWS', '_GAP_LOCK', '_GAP_TEXT',
           '_INFLIGHT', '_INFLIGHT_LOCK', '_INFLIGHT_STATE', '_INFLIGHT_STEP', '_INFLIGHT_INSTANCE', '_INFLIGHT_STARTED_MS'}
body = [n for n in tree.body if (isinstance(n, ast.FunctionDef) and n.name in functions)
        or (isinstance(n, ast.Assign) and any(isinstance(t, ast.Name) and t.id in assigns for t in n.targets))
        or (isinstance(n, ast.AnnAssign) and isinstance(n.target, ast.Name) and n.target.id in assigns)]
found = {n.name for n in body if isinstance(n, ast.FunctionDef)} | {t.id for n in body if isinstance(n, ast.Assign) for t in n.targets} | {n.target.id for n in body if isinstance(n, ast.AnnAssign)}
assert found >= functions | assigns, f'missing from the addon: {sorted((functions | assigns) - found)}'

real_urlopen = urllib.request.urlopen
timeouts = []


def short_urlopen(req, timeout=None, **kw):
    timeouts.append(timeout)
    return real_urlopen(req, timeout=min(timeout or 5, LIMIT), **kw)


# The addon calls `urllib.request.urlopen`, so the module attribute is what is replaced.
urllib.request.urlopen = short_urlopen
warnings = []
pending = []
ns = dict(json=json, time=time, urllib=urllib, VERBOSE=False, threading=threading, os=__import__('os'),
          ctx=types.SimpleNamespace(log=types.SimpleNamespace(warn=warnings.append)),
          _SPOOL_LOCK=threading.Lock(), _SEND_SLOTS=threading.BoundedSemaphore(64),
          _SEND_QUEUE=types.SimpleNamespace(put=pending.append),
          _IDENTITY_PATH=home / 'identity', SPOOL_DIR=home / 'pending', INFLIGHT_DIR=home / 'inflight',
          _get_redlog_connection=lambda: (port, token))
exec(compile(ast.Module(body=body, type_ignores=[]), '<production-transport>', 'exec'), ns)

queued = ns['_send_to_redlog']({'agent_type': 'scanner', 'target_id': 'r09.test', 'data': {
    'subtype': 'http_response', 'flow_id': 'r09-flow', 'method': 'GET', 'status_code': 200,
    'url': 'https://r09.test/private?token=SECRET',
    'response_headers': [['set-cookie', 'SECRET']]}})
assert queued is True and len(pending) == 1
started = time.time()
pending.pop()()
queued_ms = int((time.time() - started) * 1000)
synchronous = ns['_send_to_redlog_and_get_id']({'agent_type': 'dns', 'target_id': 'r09.test', 'data': {
    'subtype': 'dns_query', 'flow_id': 'r09-dns', 'query': 'secret-name.r09.test', 'qtype': 'A'}})
spool = [json.loads(p.read_text()) for p in sorted((home / 'pending').glob('*.json'))]
print(json.dumps({'queuedMs': queued_ms, 'synchronousId': synchronous, 'timeouts': timeouts,
                  'warnings': warnings, 'spool': spool}))
