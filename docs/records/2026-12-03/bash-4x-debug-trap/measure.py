#!/usr/bin/env python3
"""One-off measurement: does an interactive bash lose its DEBUG trap to an
interrupt that lands while the trap's own string is finishing (#942), and does
the hook's revive line (`builtin source /dev/stdin <<<'return 0' || :`, #982)
bring it back without changing how the shell otherwise behaves.

Each case runs in a fresh interactive `bash --norc --noprofile` behind a PTY.
`local` is this machine's /bin/bash with an empty environment, a scratch HOME
and no history file. Any other label is a `bash:<tag>` container, started with
no network and removed when it exits.

Usage: measure.py <local|4.2|4.3|4.4> <case> [repeat]
Prints one JSON object per run.

The runs on record (runs-*.jsonl, 68 per version, 2026-12-03): det-first,
det-last, det-first-prompt and det-last-prompt 3 times each; natural and
natural-prompt 20 times each; side-set-e, side-err, side-traps and side-status
once; side-cost 6 times; det-first-fn and det-last-fn 3 times each. The
record is docs/records/2026-12-03/DECISIONS.md, section 6.

As run, the scratch HOME was a `home` folder beside this file. Here it is a
temporary directory, so that running this again leaves nothing in the
repository.
"""
import fcntl, json, os, pty, random, re, select, shutil, struct, subprocess, sys, tempfile, termios, time

READY = b'@@READY@@ '
REVIVE = "builtin source /dev/stdin 2>/dev/null <<<'return 0' || :"
SCRATCH_HOME = None


def argv_for(label, name):
    if label == 'local':
        global SCRATCH_HOME
        if SCRATCH_HOME is None:
            SCRATCH_HOME = tempfile.mkdtemp(prefix='redlog-bashver-home-')
        home = SCRATCH_HOME
        return ['/usr/bin/env', '-i', 'PATH=/usr/bin:/bin', 'TERM=dumb', f'HOME={home}', 'HISTFILE=/dev/null',
                '/bin/bash', '--norc', '--noprofile', '-i']
    docker = shutil.which('docker')
    return [docker, 'run', '--rm', '-i', '-t', '--network', 'none', '--name', name,
            '-e', 'TERM=dumb', '-e', 'HISTFILE=/dev/null', f'bash:{label}', 'bash', '--norc', '--noprofile', '-i']


class Shell:
    def __init__(self, label):
        self.label = label
        self.name = f'redlog-bashver-{os.getpid()}-{int(time.time() * 1000) % 100000}'
        argv = argv_for(label, self.name)
        self.pid, self.fd = pty.fork()
        if self.pid == 0:
            os.execv(argv[0], argv)
        fcntl.ioctl(self.fd, termios.TIOCSWINSZ, struct.pack('HHHH', 50, 250, 0, 0))
        self.buf = b''
        self.pos = 0
        self.eof = False

    def _pump(self, timeout):
        r, _, _ = select.select([self.fd], [], [], timeout)
        if not r:
            return False
        try:
            data = os.read(self.fd, 65536)
        except OSError:
            data = b''
        if not data:
            self.eof = True
            return False
        self.buf += data
        return True

    def wait_ready(self, timeout=12.0):
        end = time.time() + timeout
        while True:
            i = self.buf.find(READY, self.pos)
            if i >= 0:
                self.pos = i + len(READY)
                return True
            left = end - time.time()
            if left <= 0 or self.eof:
                return False
            self._pump(min(left, 0.25))

    def wait_output(self, timeout):
        end = time.time() + timeout
        while not self.buf and not self.eof and time.time() < end:
            self._pump(0.2)

    def send(self, text):
        os.write(self.fd, text.encode() + b'\n')

    def raw(self, data):
        os.write(self.fd, data)

    def close(self):
        if not self.eof:
            try:
                self.send('exit')
            except OSError:
                pass
        end = time.time() + 6
        while not self.eof and time.time() < end:
            self._pump(0.2)
        done = False
        for _ in range(30):
            try:
                pid, _ = os.waitpid(self.pid, os.WNOHANG)
            except ChildProcessError:
                pid = self.pid
            if pid:
                done = True
                break
            time.sleep(0.1)
        if not done:
            try:
                os.kill(self.pid, 15)
            except ProcessLookupError:
                pass
            if self.label != 'local':
                # Only the container this run started, by the name it gave it.
                subprocess.run([shutil.which('docker'), 'rm', '-f', self.name], capture_output=True)
        try:
            os.close(self.fd)
        except OSError:
            pass

    def results(self):
        text = self.buf.decode('utf-8', 'replace').replace('\r', '')
        return re.findall(r'^RESULT (.*)$', text, re.M)

    def trap_lines(self):
        text = self.buf.decode('utf-8', 'replace').replace('\r', '')
        return re.findall(r'^(trap -- .*)$', text, re.M)


PS1 = "PS1='@@RE''ADY@@ '"


def run_lines(label, steps):
    """steps: str = a line to type and wait for the prompt; ('ctrlc', seconds)
    = a line was just typed, interrupt it after that long."""
    sh = Shell(label)
    out = {'label': label, 'ok': True, 'notes': []}
    try:
        sh.wait_output(15)
        time.sleep(0.3)
        sh.send(PS1)
        if not sh.wait_ready(15):
            out['ok'] = False
            out['notes'].append('no first prompt')
            return out, sh
        for step in steps:
            if isinstance(step, tuple) and step[0] == 'loop-ctrlc':
                sh.send(step[1])
                time.sleep(step[2])
                sh.raw(b'\x03')
                if not sh.wait_ready(6):
                    out['notes'].append('second ctrl-c needed')
                    sh.raw(b'\x03')
                    if not sh.wait_ready(6):
                        out['ok'] = False
                        out['notes'].append('loop not interrupted')
                        return out, sh
                continue
            sh.send(step)
            if step.strip() == 'exit':
                break
            if not sh.wait_ready(12):
                out['ok'] = False
                out['notes'].append(f'no prompt after: {step[:60]}')
                return out, sh
        return out, sh
    finally:
        sh.close()
        out['results'] = sh.results()
        out['traps'] = sh.trap_lines()
        out['eof'] = sh.eof


def res(tag, expr):
    return f'echo "RES""ULT {tag} {expr}"'


def case_det(label, kill_last, prompt_revive, prompt_fn=False):
    trap = ("trap $'log=\"$log|$BASH_COMMAND\"\\n$arm' DEBUG" if kill_last
            else "trap $'$arm\\nlog=\"$log|$BASH_COMMAND\"' DEBUG")
    steps = [res('version', '$BASH_VERSION')]
    if prompt_fn:
        # The hook's arrangement: the revive is the first line of a prompt
        # function, and PROMPT_COMMAND runs more pieces after that function
        # (`_redlog_prompt_command;…;_redlog_arm`). A DEBUG trap does not fire
        # inside a function, so the first firing after the revive is for the
        # next piece.
        steps.append(f'pc() {{ {REVIVE}; : inner; }}')
        steps.append("PROMPT_COMMAND='pc; : tail'")
    elif prompt_revive:
        steps.append(f'PROMPT_COMMAND={json.dumps(REVIVE)}'.replace("'return 0'", "'return 0'"))
    steps += [
        'cut() { arm=; kill -INT $$; }',
        'log=; arm=',
        trap,
        ': a; : b',
        res('base', 'log=$log') + '; log=',
        'arm=cut; : victim',
        res('after-int', 'log=$log') + '; log=',
        ': c; : d',
        res('later', 'log=$log') + '; log=',
    ]
    if not prompt_revive:
        steps += [REVIVE, ': e; : f', res('after-revive', 'log=$log') + '; log=']
    steps += ['trap -p DEBUG', 'exit']
    out, _ = run_lines(label, steps)
    r = dict(x.split(' ', 1) if ' ' in x else (x, '') for x in out['results'])
    later = r.get('later', '')
    out['dead_after_interrupt'] = (': c' not in later) if 'later' in r else None
    if not prompt_revive:
        after = r.get('after-revive', '')
        # `: f`, not `: e`: on 3.2 the first trap after a revive still reports
        # the interrupted moment's $BASH_COMMAND (#982), so `: e` shows as the
        # victim line even though the trap ran.
        out['revived'] = (': f' in after) if 'after-revive' in r else None
        out['first_after_revive_is_stale'] = (': e' not in after) if 'after-revive' in r else None
    else:
        # The line typed right after the interrupt is the `after-int` echo. Its
        # own trap firing is in the log it prints only when that firing
        # reported the echo and not the interrupted moment's command.
        out['next_line_reported_as_itself'] = ('ULT after-int' in r['after-int']) if 'after-int' in r else None
    return out


def case_natural(label, prompt_revive):
    steps = [res('version', '$BASH_VERSION')]
    if prompt_revive:
        steps.append(f'PROMPT_COMMAND={json.dumps(REVIVE)}')
    steps += [
        'n=0; t() { n=$((n+1)); }',
        'trap \'t "$?" "$_"\' DEBUG',
        ('loop-ctrlc', 'while :; do :; done', 0.25 + random.random() * 0.35),
        res('n1', '$n'),
        ': c; : d; : e',
        res('n2', '$n'),
        'exit',
    ]
    out, _ = run_lines(label, steps)
    r = dict(x.split(' ', 1) for x in out['results'] if ' ' in x)
    if 'n1' in r and 'n2' in r:
        out['dead_after_interrupt'] = int(r['n2']) == int(r['n1'])
    else:
        out['dead_after_interrupt'] = None
    return out


def case_side(label, which):
    pc = f'PROMPT_COMMAND={json.dumps(REVIVE)}'
    if which == 'set-e':
        steps = [res('version', '$BASH_VERSION'), pc, 'set -e', ': a', ': b', res('set-e', 'alive'), 'exit']
    elif which == 'err':
        steps = [res('version', '$BASH_VERSION'), pc, 'trap \'echo "RES""ULT errtrap $BASH_COMMAND"\' ERR',
                 ': a', ': b', res('err', 'done'), 'exit']
    elif which == 'traps':
        steps = [res('version', '$BASH_VERSION'), 'trap \'echo "RES""ULT exit-trap fired"\' EXIT',
                 "trap 'dbg=$((dbg+1))' DEBUG", 'trap -p DEBUG', REVIVE, 'trap -p DEBUG', 'trap -p EXIT',
                 res('dbg', '$dbg'), ': x', res('dbg2', '$dbg'), 'exit']
    elif which == 'status':
        steps = [res('version', '$BASH_VERSION'), pc, '(exit 7)', res('status', '$?'), 'exit']
    elif which == 'cost':
        steps = [res('version', '$BASH_VERSION'), f'rv() {{ {REVIVE}; return 0; }}',
                 "TIMEFORMAT='RES''ULT cost %R'", 'time for ((i=0;i<2000;i++)); do rv; done', 'exit']
    else:
        raise SystemExit(f'unknown side case {which}')
    out, _ = run_lines(label, steps)
    return out


CASES = {
    'det-first': lambda l: case_det(l, kill_last=False, prompt_revive=False),
    'det-last': lambda l: case_det(l, kill_last=True, prompt_revive=False),
    'det-first-prompt': lambda l: case_det(l, kill_last=False, prompt_revive=True),
    'det-last-prompt': lambda l: case_det(l, kill_last=True, prompt_revive=True),
    'det-first-fn': lambda l: case_det(l, kill_last=False, prompt_revive=True, prompt_fn=True),
    'det-last-fn': lambda l: case_det(l, kill_last=True, prompt_revive=True, prompt_fn=True),
    'natural': lambda l: case_natural(l, prompt_revive=False),
    'natural-prompt': lambda l: case_natural(l, prompt_revive=True),
    'side-set-e': lambda l: case_side(l, 'set-e'),
    'side-err': lambda l: case_side(l, 'err'),
    'side-traps': lambda l: case_side(l, 'traps'),
    'side-status': lambda l: case_side(l, 'status'),
    'side-cost': lambda l: case_side(l, 'cost'),
}

if __name__ == '__main__':
    label, case = sys.argv[1], sys.argv[2]
    repeat = int(sys.argv[3]) if len(sys.argv) > 3 else 1
    for i in range(repeat):
        out = CASES[case](label)
        out['case'] = case
        out['run'] = i + 1
        print(json.dumps(out, ensure_ascii=False), flush=True)
