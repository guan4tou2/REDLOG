import ast, json, os, pathlib, sys, threading, time, types
# Writes one capture_gap to a spool directory the way the addon does: its own
# `_gap_record` builds the record and its own `_save_gaps` writes it. No
# mitmproxy, no refusal is simulated; the window is given.
#
#   mitm-write-gap.py <spool-dir> <identity-json> <reason> <units> <started-ms> <ended-ms>
spool, identity, reason, units, started, ended = sys.argv[1:7]
tree = ast.parse(pathlib.Path('hooks/mitmproxy-addon.py').read_text(encoding='utf-8'))
functions = {'_write_spool_record', '_gap_record', '_save_gaps'}
body = [n for n in tree.body if (isinstance(n, ast.FunctionDef) and n.name in functions)
        or (isinstance(n, ast.Assign) and any(isinstance(t, ast.Name) and t.id == '_GAP_TEXT' for t in n.targets))]
assert len(body) == 4, 'the addon no longer has _write_spool_record, _gap_record, _save_gaps and _GAP_TEXT'
warnings = []
ns = dict(json=json, time=time, os=os, SPOOL_DIR=pathlib.Path(spool), _SPOOL_LOCK=threading.Lock(),
          ctx=types.SimpleNamespace(log=types.SimpleNamespace(warn=warnings.append)))
exec(compile(ast.Module(body=body, type_ignores=[]), '<production-gap-writer>', 'exec'), ns)
window = {'reason': reason, 'identity': json.loads(identity), 'units': int(units), 'bytes': 0,
          'started': int(started), 'last': int(ended)}
ns['_save_gaps']([ns['_gap_record'](window, int(ended))])
assert not warnings, warnings
print('gap written')
