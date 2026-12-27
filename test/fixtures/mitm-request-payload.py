"""What the mitmproxy addon sends for a request with a given body.

Loads hooks/mitmproxy-addon.py unmodified with a stand-in for the `mitmproxy`
package (not installed in CI) and calls the addon's own `request` hook once per
case. Only `_send_to_redlog` is replaced: it records the payload instead of
posting it.

Usage: python3 -I mitm-request-payload.py <addon path> [watchdog seconds] < input.json
  input.json: {"groups": [{"env": {"NAME": "value"}, "cases": [case, ...]}, ...]}
    or a bare list of cases, which is one group with no env of its own.
  case: {"content_type": "...", "body_b64": "...", "url": "optional"}
Prints {"python": "<version>", "groups": [{"results": [{"data": {...}} | {"error": "<exception name>"}, ...]}, ...]}.

The addon reads its settings (REDLOG_MAX_BODY and the rest) when it loads, so
each group sets its env over the environment this process started with and
loads a fresh copy of the addon: many settings, one Python start-up.

Run with HOME (and USERPROFILE) pointing at an empty directory: the addon reads
~/.redlog files when it loads.

With a watchdog, a run still going after that many seconds prints every
thread's stack to stderr and exits, so a stall says where it was.
"""
import base64
import faulthandler
import importlib.util
import json
import os
import re
import sys
import types
from urllib.parse import urlparse
from unittest import mock


def stub_mitmproxy() -> None:
    root = types.ModuleType('mitmproxy')
    for name in ('http', 'tcp', 'tls', 'ctx'):
        sub = mock.MagicMock(name=f'mitmproxy.{name}')
        setattr(root, name, sub)
        sys.modules[f'mitmproxy.{name}'] = sub
    sys.modules['mitmproxy'] = root


class Headers:
    def __init__(self, pairs):
        self._pairs = list(pairs)

    def items(self, multi=False):
        return list(self._pairs)

    def get(self, name, default=None):
        for k, v in self._pairs:
            if k.lower() == name.lower():
                return v
        return default


class Request:
    def __init__(self, content_type: str, content: bytes, url: str):
        destination = urlparse(url)
        self.pretty_url = url
        self.host = self.pretty_host = destination.hostname
        self.host_header = destination.netloc
        self.method = 'POST'
        self.http_version = 'HTTP/1.1'
        self.stream_id = None
        self.headers = Headers([('Host', self.host_header), ('Content-Type', content_type)])
        self.content = content
        self.timestamp_start = 1000.0
        self.timestamp_end = 1000.01

    def get_text(self, strict=True):
        # mitmproxy decodes with the charset the content type names.
        found = re.search(r'charset=([\w-]+)', self.headers.get('Content-Type', ''), re.I)
        return self.content.decode(found.group(1) if found else 'utf-8', errors='strict' if strict else 'replace')


def load_addon(path: str):
    spec = importlib.util.spec_from_file_location('redlog_mitmproxy_addon', path)
    addon = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(addon)
    return addon


def run_group(addon_path: str, cases: list) -> list:
    addon = load_addon(addon_path)
    sent = []
    addon._send_to_redlog = lambda payload: sent.append(json.loads(json.dumps(payload))) or True
    addon._socket_owner_pid = lambda addr: None
    hooks = addon.RedLogAddon()

    results = []
    for n, case in enumerate(cases):
        flow = types.SimpleNamespace(
            id=f'flow-{n}',
            metadata={},
            request=Request(case['content_type'], base64.b64decode(case['body_b64']), case.get('url', 'http://10.0.0.5:8080/api/items')),
            response=None,
            client_conn=types.SimpleNamespace(peername=('127.0.0.1', 51234)),
            server_conn=types.SimpleNamespace(peername=None, via=None),
        )
        sent.clear()
        try:
            hooks.request(flow)
        except BaseException as exc:  # what mitmproxy would catch and log
            results.append({'error': type(exc).__name__})
            continue
        results.append({'data': sent[0]['data']} if sent else {'error': 'nothing sent'})
    return results


def main() -> None:
    if len(sys.argv) > 2:
        faulthandler.dump_traceback_later(float(sys.argv[2]), exit=True)
    stub_mitmproxy()
    given = json.load(sys.stdin)
    groups = given['groups'] if isinstance(given, dict) else [{'env': {}, 'cases': given}]
    start_env = dict(os.environ)
    out = []
    for group in groups:
        os.environ.clear()
        os.environ.update(start_env)
        os.environ.update(group.get('env') or {})
        out.append({'results': run_group(sys.argv[1], group['cases'])})
    json.dump({'python': sys.version.split()[0], 'groups': out}, sys.stdout)
    sys.stdout.flush()
    faulthandler.cancel_dump_traceback_later()


main()
