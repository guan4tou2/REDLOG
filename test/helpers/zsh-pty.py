#!/usr/bin/env python3
"""Drive a real interactive zsh on a pty, one command at a time.

Spec 052's adapter is built on zsh's `preexec`/`precmd`. Neither fires under
`zsh -c`, and a piped stdout hides the line discipline that the relay has to
leave intact — so the only honest way to test it is a pty with an interactive
shell on the far end.

Node could do this with `node-pty`, a native module this repository already
fights with (`electron-rebuild -w` fails on it). Python's `pty` is standard
library, and Kali — the delivery target — ships Python 3. So the driver lives
here and the TypeScript side shells out to it.

Protocol: a JSON job on stdin, a JSON report on stdout. Nothing else is printed
to stdout, so a crash is distinguishable from a result.

  {"home": "/tmp/h", "zdotdir": "/tmp/h", "commands": ["whoami"],
   "timeout_s": 15, "settle_s": 0.25}

  {"ok": true, "steps": [{"command": "whoami", "output": "root"}],
   "exit_code": 0, "transcript": "..."}

Synchronisation is by prompt, not by sleeping: the shell is given a unique
PS1, and each command is considered finished when that marker comes back.
A sleep long enough to be safe on a loaded machine is long enough to make the
suite unusable, and a sleep short enough to be usable is a flake.
"""
import fcntl
import glob
import json
import os
import pty
import re
import select
import shutil
import signal
import socket
import struct
import subprocess
import sys
import tempfile
import termios
import time
import uuid

ANSI = re.compile(r"\x1b\[[0-9;?]*[a-zA-Z]|\x1b[=>\]].*?(?:\x07|\x1b\\)?|\x1b[=>]|\r")


def strip_ansi(text):
    return ANSI.sub("", text)



def outboxes_settled(home, final):
    """Whether the hooks' outbox senders (#25) have done what was written.

    Mid-session (`final` false): every sender has read its newest segment to
    the end. After the shells have gone (`final`): every sender has drained
    and removed its outbox, which it does once its shell is gone. A test that
    reads `pending/` or the collector before then reads a sender part-way."""
    d = os.path.join(home, ".redlog", "outbox")
    try:
        names = os.listdir(d)
    except OSError:
        return True
    logs = [n for n in names if n.endswith(".log")]
    if final:
        return not logs
    for status in (n for n in names if n.endswith(".status")):
        base = status[: -len(".status")]
        try:
            with open(os.path.join(d, status)) as fh:
                fields = fh.read().split()
            gen, offset = int(fields[1]), int(fields[2])
        except (OSError, ValueError, IndexError):
            return False
        gens = [int(n[len(base) + 1:-4]) for n in logs if n.startswith(base + ".") and n[len(base) + 1:-4].isdigit()]
        if not gens:
            continue
        if gen != max(gens):
            return False
        try:
            if os.path.getsize(os.path.join(d, "%s.%d.log" % (base, gen))) != offset:
                return False
        except OSError:
            return False
    return True


def read_sender_restarts(home):
    """The lines `_redlog_outbox_note_restart` wrote: one per sender a shell
    found gone and started again. Numbers only."""
    try:
        with open(os.path.join(home, ".redlog", "outbox", "sender-restarts.txt"), encoding="utf-8") as fh:
            return [line.rstrip("\n") for line in fh if line.strip()][:50]
    except OSError:
        return []


def wait_outboxes(home, final, timeout=15.0):
    deadline = time.time() + timeout
    while time.time() < deadline:
        if outboxes_settled(home, final):
            return True
        time.sleep(0.02)
    return False

class Session:
    def __init__(self, job):
        self.marker = "RLPTY-" + uuid.uuid4().hex[:12]
        self.sequence = 0
        self.job = job
        self.timeout = float(job.get("timeout_s", 15))
        self.settle = float(job.get("settle_s", 0.25))
        self.buffer = ""
        self.transcript = []

    def make_home(self):
        """The throwaway HOME is created HERE, on the shell's own filesystem.

        It used to be made by the caller and handed over as a path. On Windows
        that meant `/mnt/c/...`, and every read the shell and the adapter do —
        the rc, `.redlog`, zsh's compdump, the adapter's spool — crossed the
        9p mount. One command took over thirty seconds that way and six when
        the same HOME was local, which reads as a hung adapter rather than as
        a slow filesystem.
        """
        home = tempfile.mkdtemp(prefix="redlog-zsh-")
        nested = self.job.get("nested_shells")
        nested_prompt = (
            'export _RL_DEPTH=$((${_RL_DEPTH:-0}+1))\n'
            'PS1="%s:$_RL_DEPTH "\n' % self.marker
        ) if nested else ""
        if nested or self.job.get("shell_kind") == "bash":
            # The prompt carries a sequence so a redrawn old prompt cannot be
            # mistaken for the next command finishing. It is counted in a
            # PROMPT_COMMAND set BEFORE the rc, so the adapter wraps it as the
            # operator's own and it runs while the DEBUG trap is disarmed;
            # appended after the adapter it would run armed and be recorded as
            # the command.
            with open(os.path.join(home, ".bashrc"), "w") as fh:
                fh.write("HISTFILE=%s/.bash_history\n" % home)
                fh.write("_RL_SEQ=-1\n_rl_seq() { _RL_SEQ=$((_RL_SEQ+1)); }\n")
                fh.write("PROMPT_COMMAND=_rl_seq\n")
                fh.write("PS1='%s:${_RL_SEQ} '\n" % self.marker)
                fh.write(self.job.get("rc", "") + "\n")
                fh.write(nested_prompt)
        with open(os.path.join(home, ".zshenv"), "w") as fh:
            # The same as the `-d` this harness starts zsh with, for a zsh the
            # test itself starts without it (`exec zsh`, `exec $SHELL`): on
            # Debian and Ubuntu the global zshrc runs compinit, which on a CI
            # runner stops to ask "ignore insecure directories? [y/n]", and the
            # replacement shell never reaches a prompt. This file is read
            # before the global ones, and unsetting the option here skips them.
            fh.write("unsetopt GLOBAL_RCS\n")
        with open(os.path.join(home, ".zshrc"), "w") as fh:
            # PROMPT_SP makes zsh print a reverse-video `%` and a line of
            # spaces whenever the previous output did not end with a newline,
            # so the terminal shows where the output stopped. It is a feature
            # for a human and noise for an assertion — a test comparing a
            # one-word file's contents reads `auto\n%` and fails on the
            # prompt's politeness rather than on anything the product did.
            fh.write("unsetopt PROMPT_SP 2>/dev/null\n")
            fh.write(self.job.get("rc", "") + "\n")
            # A redraw can repeat an old prompt. Only a prompt bearing this
            # typed line's sequence proves that line has completed.
            fh.write("autoload -Uz add-zsh-hook\n")
            fh.write("typeset -gi _REDLOG_DRIVER_SEQ=0\n")
            fh.write("_redlog_driver_preexec() { (( _REDLOG_DRIVER_SEQ += 1 )); }\n")
            fh.write("add-zsh-hook preexec _redlog_driver_preexec\n")
            fh.write("setopt PROMPT_SUBST\n")
            fh.write(nested_prompt)
        redlog = self.job.get("redlog")
        if redlog:
            d = os.path.join(home, ".redlog")
            os.makedirs(d, exist_ok=True)
            with open(os.path.join(d, "api-port"), "w") as fh:
                fh.write(str(redlog["port"]))
            with open(os.path.join(d, "api-token"), "w") as fh:
                fh.write(str(redlog["token"]))
            # A project is open unless the job says it is not. RedLog writes
            # this file when a project opens and removes it when it closes, so
            # "RedLog is there, with no identity" is the state with no project
            # to record into — and in that state the adapters do not relay a
            # command's output (#856). A job that wants that state passes
            # `identity: null`. `hooks/redlog-session.py` also reads the file
            # at session start and refuses without it (spec 022).
            identity = redlog.get("identity", {"engagementId": "pty-harness", "operatorId": "pty-operator"})
            if identity:
                with open(os.path.join(d, "active-identity.json"), "w") as fh:
                    json.dump(identity, fh)
        return home

    def start(self):
        env = dict(os.environ)
        # A suite run from inside tmux would otherwise hand every shell under
        # test the runner's own pane, and every event would carry it (#176).
        # A job that is about tmux sets these itself.
        env.pop("TMUX", None)
        env.pop("TMUX_PANE", None)
        # The shell here is interactive on a real pty, as a terminal's is, so
        # the hook's interactive guard is exercised, not switched off by the
        # variable test/setup.ts sets for `-c` children. A job can set it.
        env.pop("REDLOG_HOOK_NONINTERACTIVE", None)
        env.update(self.job.get("env", {}))
        home = self.home = self.make_home()
        env["HOME"] = home
        env["ZDOTDIR"] = self.job.get("zdotdir", home)
        env["TERM"] = "xterm-256color"
        env["PROMPT"] = self.marker + ":${_REDLOG_DRIVER_SEQ} "
        env["PS1"] = env["PROMPT"]
        # No colour from the shell itself; the relay's own colour handling is
        # what the tests are about, not the prompt's.
        env.pop("ZSH_THEME", None)
        env.pop("_RL_DEPTH", None)

        self.master, slave = pty.openpty()
        # A pty is born 0x0, which is not a terminal anything can lay itself
        # out on — `ls` columns, `tput cols` and `less` all read this. Spec
        # 052 #288 compares them with and without the adapter, so the size has
        # to be one a test can tell apart from the fallback of 80x24.
        rows, cols = self.job.get("winsize", [24, 80])
        fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack("HHHH", rows, cols, 0, 0))

        def become_session_leader_with_this_tty():
            # `setsid` alone starts a session with NO controlling terminal. The
            # shell then still reads and writes the pty, so every earlier test
            # worked — but the kernel only turns Ctrl-C / Ctrl-Z into SIGINT /
            # SIGTSTP for a session's controlling terminal, and zsh only does
            # job control on one. Without this, `^Z` is just a byte, `jobs` is
            # empty and `fg` has nothing to resume (spec 052 T044).
            os.setsid()
            fcntl.ioctl(0, termios.TIOCSCTTY, 0)

        # `-d` (NO_GLOBAL_RCS): the distro's /etc/zsh/zshrc is not under test.
        # On Debian and Ubuntu it runs compinit, and on a CI runner whose
        # directories are group-writable compinit stops to ask "ignore
        # insecure directories? [y/n]" — so no prompt ever arrived and every
        # spec here failed as "no prompt after startup", on the first run that
        # had zsh installed at all. The rc under test is the one in ZDOTDIR.
        if self.job.get("shell_kind") == "bash":
            argv = [self.job.get("shell") or shutil.which("bash", path=env.get("PATH")) or "bash",
                    "--noprofile", "--rcfile", os.path.join(home, ".bashrc"), "-i"]
        else:
            argv = [self.job.get("shell") or shutil.which("zsh", path=env.get("PATH")) or "zsh", "-d", "-i"]
        self.proc = subprocess.Popen(
            argv,
            preexec_fn=become_session_leader_with_this_tty,
            stdin=slave, stdout=slave, stderr=slave,
            env=env, cwd=self.job.get("cwd", home),
        )
        os.close(slave)
        # The first prompt proves the shell is up and the rc has been read.
        if self.job.get("nested_shells"):
            self.read_until_text(self.marker + ":1 ", "startup")
        else:
            self.read_until_marker(label="startup")

    def read_until_marker(self, label, timeout=None):
        expected = self.marker + ":" + str(self.sequence) + " "
        deadline = time.time() + (timeout or self.timeout)
        while expected not in self.buffer:
            if time.time() > deadline:
                raise TimeoutError("no prompt after " + label)
            r, _, _ = select.select([self.master], [], [], 0.2)
            if not r:
                continue
            try:
                chunk = os.read(self.master, 65536)
            except OSError:
                raise TimeoutError("pty closed during " + label)
            if not chunk:
                raise TimeoutError("pty EOF during " + label)
            text = chunk.decode("utf-8", "replace")
            self.buffer += text
            self.transcript.append(text)
        before, _, rest = self.buffer.partition(expected)
        self.buffer = rest
        return before

    def run(self, command):
        written_at = time.time()
        self.sequence += 1
        os.write(self.master, (command + "\n").encode("utf-8"))
        raw = self.read_until_marker(label=command)
        # What an operator waits for: the line sent until the next prompt is
        # drawn. Taken BEFORE the drain below, which holds every command for
        # `settle` seconds whatever the shell did — so the step's `ms`, which
        # includes it, is mostly this harness's own wait and says nothing about
        # what the adapter costs.
        self.last_prompt_ms = (time.time() - written_at) * 1000
        # Drain anything that arrives just after the prompt (a hook that writes
        # on precmd lands here), so the next command's output is not polluted.
        deadline = time.time() + self.settle
        while time.time() < deadline:
            r, _, _ = select.select([self.master], [], [], 0.05)
            if not r:
                continue
            chunk = os.read(self.master, 65536)
            if not chunk:
                break
            text = chunk.decode("utf-8", "replace")
            self.buffer += text
            self.transcript.append(text)
        # Preserve bytes after the first prompt in this interval and retire
        # redraw markers, rather than making them the next command's result.
        raw += self.buffer
        self.buffer = ""
        raw = re.sub(re.escape(self.marker) + r":\d+ ", "", raw)
        # What the terminal was actually sent, before the escape sequences are
        # stripped for reading. Colour IS an escape sequence, so a test that
        # asks "did `ls` colour its output" cannot ask the cleaned text.
        self.last_raw = raw
        clean = strip_ansi(raw)
        lines = [ln for ln in clean.split("\n")]
        # zsh echoes the command it was given; drop that first line only when
        # it is the echo, never a line of real output that happens to match.
        if lines and lines[0].strip().endswith(command.strip()):
            lines = lines[1:]
        return "\n".join(lines).strip("\n")

    # ── Steps that are not "type a line, wait for the prompt" ───────────────
    #
    # Spec 052 T044 is about a command that does NOT return to the prompt: a
    # listener holds the terminal until something connects, and the operator's
    # next keystroke is a control character, not a line. The string form of a
    # command cannot express either, so a command may also be a dict:
    #
    #   {"line": "nc -lvnp 4444", "until": "listening on"}
    #       type a line, then wait for TEXT instead of the prompt
    #   {"raw": "\u001a"}
    #       write bytes as they are — no newline — then wait for the prompt.
    #       `\u001a` is Ctrl-Z, delivered through the pty's own line
    #       discipline, so the kernel turns it into SIGTSTP exactly as a
    #       keyboard would.
    #   {"raw": "\u0003", "resendEvery": 2}
    #       the same, sent again every 2 s while no prompt comes.
    #   {"peer": {"port": 4444, "send": "hi\n", "hold": 0.5}}
    #       connect to a port from OUTSIDE the terminal — the other end of a
    #       reverse shell — send something, hold, hang up.
    #   {"prompt": true}
    #       wait for the prompt without sending anything
    #
    # A plain string is unchanged, so every existing suite is untouched.

    def read_until_text(self, needle, label, timeout=None):
        deadline = time.time() + (timeout or self.timeout)
        while needle not in self.buffer:
            if time.time() > deadline:
                raise TimeoutError("never saw %r during %s" % (needle, label))
            r, _, _ = select.select([self.master], [], [], 0.2)
            if not r:
                continue
            try:
                chunk = os.read(self.master, 65536)
            except OSError:
                raise TimeoutError("pty closed during " + label)
            if not chunk:
                raise TimeoutError("pty EOF during " + label)
            text = chunk.decode("utf-8", "replace")
            self.buffer += text
            self.transcript.append(text)
        before, _, rest = self.buffer.partition(needle)
        self.buffer = rest
        return before + needle

    def terminal_state(self):
        """The terminal's owner and modes, and every process in its session."""
        lines = []
        shell = self.proc.pid
        lines.append("[terminal] shell pid=%d foreground pgrp=%d" % (shell, os.tcgetpgrp(self.master)))
        lflag = termios.tcgetattr(self.master)[3]
        lines.append("[terminal] modes: " + " ".join(
            ("" if lflag & getattr(termios, name) else "-") + name.lower()
            for name in ("ICANON", "ECHO", "ISIG", "NOFLSH", "TOSTOP")))
        listing = subprocess.run(
            ["ps", "-eo", "pid=,ppid=,pgid=,sess=,stat=,args="],
            capture_output=True, text=True, timeout=5,
        ).stdout.splitlines()
        for row in listing:
            cols = row.split(None, 5)
            if len(cols) == 6 and cols[3] == str(shell):
                lines.append("[terminal] pid=%s ppid=%s pgid=%s stat=%s %s" % (cols[0], cols[1], cols[2], cols[4], cols[5][:160]))
        return "\n".join(lines)

    def step(self, spec):
        if "exit" in spec:
            # Type a line that ends the shell (`exit 3`) and wait for the
            # process to go: there is no prompt to wait for. The output is the
            # shell's own exit status, as a decimal string. `close` then finds
            # nothing to do.
            os.write(self.master, (spec["exit"] + "\n").encode("utf-8"))
            deadline = time.monotonic() + self.timeout
            while self.proc.poll() is None:
                if time.monotonic() > deadline:
                    raise TimeoutError("the shell did not end after " + spec["exit"])
                ready, _, _ = select.select([self.master], [], [], 0.05)
                if ready:
                    try:
                        chunk = os.read(self.master, 65536)
                    except OSError:
                        continue
                    if chunk:
                        self.transcript.append(chunk.decode("utf-8", "replace"))
            return spec["exit"], str(self.proc.returncode)
        if "hangup" in spec:
            # Type a line that runs `sleep`, and once it is the foreground job
            # close the terminal under it, as a closed window does: the shell
            # gets SIGHUP with the command still running. The output is the
            # shell's exit status, or "signal N".
            os.write(self.master, (spec["hangup"] + "\n").encode("utf-8"))
            deadline = time.monotonic() + self.timeout
            shell_group = os.getpgid(self.proc.pid)
            while True:
                if time.monotonic() > deadline:
                    raise TimeoutError("no foreground sleep after " + spec["hangup"])
                foreground = os.tcgetpgrp(self.master)
                if foreground > 0 and foreground != shell_group:
                    observed = subprocess.run(
                        ["ps", "-p", str(foreground), "-o", "comm="],
                        capture_output=True, text=True, timeout=2,
                    )
                    if observed.returncode == 0 and os.path.basename(observed.stdout.strip()) == "sleep":
                        break
                ready, _, _ = select.select([self.master], [], [], 0.01)
                if ready:
                    chunk = os.read(self.master, 65536)
                    if chunk:
                        self.transcript.append(chunk.decode("utf-8", "replace"))
            os.close(self.master)
            end = time.monotonic() + self.timeout
            while self.proc.poll() is None and time.monotonic() < end:
                time.sleep(0.05)
            if self.proc.poll() is None:
                raise TimeoutError("the shell did not end when its terminal closed")
            code = self.proc.returncode
            return spec["hangup"], ("signal %d" % -code) if code < 0 else str(code)
        if "promptLevel" in spec:
            line = spec.get("line")
            typed = line + "\n" if line is not None else spec["raw"]
            label = line if line is not None else repr(typed)
            marker = "%s:%d " % (self.marker, spec["promptLevel"])
            os.write(self.master, typed.encode("utf-8"))
            out = self.read_until_text(marker, label)
            return label, strip_ansi(out[:-len(marker)])
        if spec.get("foreground"):
            # Observe this PTY's job, rather than a global pgrep that can
            # match another test's sleep or be denied by a sandbox.
            deadline = time.monotonic() + self.timeout
            shell_group = os.getpgid(self.proc.pid)
            while time.monotonic() < deadline:
                foreground = os.tcgetpgrp(self.master)
                if foreground > 0 and foreground != shell_group:
                    # A preexec's curl/Python can itself be foreground before
                    # the command begins. Interrupt the requested job, not
                    # the recorder that is preparing it.
                    observed = subprocess.run(
                        ["ps", "-p", str(foreground), "-o", "comm="],
                        capture_output=True, text=True, timeout=2,
                    )
                    if observed.returncode == 0 and os.path.basename(observed.stdout.strip()) == spec["foreground"]:
                        return "foreground", "job running"
                # Darwin can hold the shell's terminal write until the master
                # drains it. Waiting on process state without reading output
                # then prevents the shell from launching the very job we await.
                ready, _, _ = select.select([self.master], [], [], 0.01)
                if ready:
                    chunk = os.read(self.master, 65536)
                    if not chunk:
                        raise TimeoutError("PTY closed before foreground job")
                    text = chunk.decode("utf-8", "replace")
                    self.buffer += text
                    self.transcript.append(text)
            raise TimeoutError("no foreground job in this terminal")
        if "line" in spec:
            self.sequence += 1
            os.write(self.master, (spec["line"] + "\n").encode("utf-8"))
            out = self.read_until_text(spec["until"], spec["line"], spec.get("timeout"))
            return spec["line"], strip_ansi(out)
        if "raw" in spec:
            label = "raw " + repr(spec["raw"])
            every = spec.get("resendEvery")
            if every:
                # Sent again while no prompt comes, up to the step's timeout.
                # Bash 5 can lose a keyboard SIGINT that lands while a DEBUG
                # trap runs (see bash-auto-capture-jobs.pty.test.ts); a second
                # one is acted on, as an operator's second Ctrl-C would be.
                deadline = time.time() + self.timeout
                sends = 0
                while True:
                    os.write(self.master, spec["raw"].encode("utf-8"))
                    sends += 1
                    try:
                        out = self.read_until_marker(label=label, timeout=min(every, max(0.1, deadline - time.time())))
                        break
                    except TimeoutError:
                        if time.time() >= deadline:
                            raise TimeoutError("no prompt after %s, sent %d times" % (label, sends))
                return label, strip_ansi(out)
            os.write(self.master, spec["raw"].encode("utf-8"))
            out = self.read_until_marker(label=label)
            return label, strip_ansi(out)
        if "peer" in spec:
            peer = spec["peer"]
            sock = socket.create_connection((peer.get("host", "127.0.0.1"), peer["port"]), timeout=5)
            try:
                if peer.get("send"):
                    sock.sendall(peer["send"].encode("utf-8"))
                time.sleep(float(peer.get("hold", 0.3)))
            finally:
                sock.close()
            return "peer :%d" % peer["port"], ""
        if "sh" in spec:
            # A command run OUTSIDE the terminal, against the machine the shell
            # is on — for looking at what a stuck session looks like (`ps`)
            # rather than only at what the terminal printed.
            done = subprocess.run(["/bin/sh", "-c", spec["sh"]], capture_output=True, text=True, timeout=30)
            return "sh", (done.stdout + done.stderr)
        if spec.get("prompt"):
            return "prompt", strip_ansi(self.read_until_marker(label="prompt"))
        raise ValueError("unknown step: %r" % (spec,))

    def drain_until_exit(self, seconds):
        deadline = time.monotonic() + seconds
        while self.proc.poll() is None and time.monotonic() < deadline:
            ready, _, _ = select.select([self.master], [], [], 0.05)
            if ready:
                try:
                    chunk = os.read(self.master, 65536)
                except OSError:
                    break
                if not chunk:
                    break
                self.transcript.append(chunk.decode("utf-8", "replace"))

    def close(self):
        try:
            os.write(self.master, b"exit\n")
        except OSError:
            pass
        try:
            # Drain the terminal while zsh prints its final line. On Darwin
            # waiting without a reader can block even a normal `exit`.
            self.drain_until_exit(5)
            self.proc.wait(timeout=0.1)
        except subprocess.TimeoutExpired:
            try:
                os.killpg(os.getpgid(self.proc.pid), signal.SIGKILL)
            except (ProcessLookupError, PermissionError):
                pass
            if self.proc.poll() is None:
                self.proc.kill()
            # Still reading. A killed shell's last write to the pty blocks its
            # exit on Darwin just as a normal `exit` does, so a bare
            # `wait(timeout=5)` here ran its whole five seconds and then
            # failed — on every run whose shell outlived the deadline above.
            self.drain_until_exit(5)
            self.proc.wait(timeout=0.1)
        finally:
            try:
                os.close(self.master)
            except OSError:
                pass
            if getattr(self, "home", None) and not self.job.get("keep_home"):
                # The senders read RedLog's port and token from this home for
                # each event they still hold: removed under them, those
                # events were never sent.
                wait_outboxes(self.home, True)
                self.sender_restarts = read_sender_restarts(self.home)
                shutil.rmtree(self.home, ignore_errors=True)
        return self.proc.returncode


def main():
    job = json.load(sys.stdin)
    session = Session(job)
    report = {"ok": False, "steps": [], "marker": session.marker}
    session.home = None
    try:
        session.start()
        for command in job.get("commands", []):
            if isinstance(command, dict):
                label, output = session.step(command)
                report["steps"].append({"command": label, "output": output})
            else:
                started = time.time()
                output = session.run(command)
                report["steps"].append({
                    "command": command, "output": output,
                    "raw": session.last_raw if job.get("keep_raw") else None,
                    # Per command, because the 100-command engagement (T045)
                    # is also the only place the cost of the relay shows up.
                    "ms": int((time.time() - started) * 1000),
                    "prompt_ms": round(session.last_prompt_ms, 1),
                })
        if job.get("nested_shells"):
            wait_outboxes(session.home, False)
            # glob's order is the directory's, which is arbitrary. The relay
            # names each file stamp * 1e6 + its sequence number, so the names
            # sort in the order the rows were written; the sort below is
            # stable, and rows written in the same millisecond keep that order.
            pending = sorted(glob.glob(os.path.join(session.home, ".redlog", "pending", "*.json")))
            events = []
            for path in pending:
                with open(path, encoding="utf-8") as fh:
                    events.append(json.load(fh)["data"])
            report["spooledEvents"] = sorted(events, key=lambda event: event["source_timestamp"])
        report["ok"] = True
    except Exception as exc:  # reported, never raised: the caller wants the transcript
        report["error"] = "{}: {}".format(type(exc).__name__, exc)
        # What the terminal looked like when the step gave up, taken before
        # `close` types `exit` into it. A timeout alone says a prompt did not
        # come; this says who the terminal belonged to and how it was set.
        try:
            report["error"] += "\n" + session.terminal_state()
        except Exception as state_exc:
            report["error"] += "\n[terminal state unavailable: {}]".format(state_exc)
    finally:
        try:
            report["exit_code"] = session.close()
        except Exception as exc:
            report["close_error"] = str(exc)
        report["transcript"] = strip_ansi("".join(session.transcript))
        report["senderRestarts"] = getattr(session, "sender_restarts", [])
        # The relay is started with `--owner <this pid>`, so a caller can ask
        # afterwards whether any relay of this shell outlived it.
        proc = getattr(session, "proc", None)
        if proc is not None:
            report["shell_pid"] = proc.pid
    json.dump(report, sys.stdout)


if __name__ == "__main__":
    main()
