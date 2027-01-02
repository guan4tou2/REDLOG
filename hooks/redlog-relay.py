#!/usr/bin/env python3
"""RedLog's output relay: run a command, let its bytes through, keep a copy.

This is the body of `redlog-run` (`hooks/shell-common.sh`) lifted out of the
shell. It was a pair of named pipes, two `tee`s and an inline Python event
builder; spec 052 needs the same capture from `preexec`, for every command,
and two implementations of "record a command's output" would drift. One lives
here, both callers use it (research.md D2, Principle III).

Its modes, two callers:

    redlog-relay.py run --event-out PATH [--max-bytes N] [--cwd DIR]
                        [--captured-by NAME] [--command-id ID]
                        -- COMMAND [ARG...]

        `redlog-run`: launch the command, relay its output, write the event.

    redlog-relay.py classify -- COMMAND [ARG...]        -> relayed|pty|native
    redlog-relay.py pty --dir DIR --err-fd N [--max-bytes N]
    redlog-relay.py finish --stdout-part A [--stderr-part B] [...]   -> JSON

        The shell adapters: they divert the SHELL's stdout and stderr in `preexec`
        and restores them in `precmd`, so the command itself is never launched
        by anything here and keeps its terminal, stdin and job control. What
        it is handed in place of the terminal is a pseudo-terminal, not a pipe
        — see `pty_pipe`.

    redlog-relay.py warm --ctl DIR --err-fd N --owner PID [...]

        The same relay as `pty`, without its start-up: one process per shell
        that forks a `pty` relay for each command the shell asks for (`warm`).

    redlog-relay.py pager NAME WORK_DIR [ARG...]

        What `PAGER`, `GIT_PAGER`, `MANPAGER` and `SYSTEMD_PAGER` point at, as
        a generated script, for the length of a diverted command (see
        `write_pager_wrappers`): the operator's own pager, run on the real
        terminal, so its content never reaches the relay. `finish` says the
        command's output was interactive when it ran.

    redlog-relay.py boot --home DIR --session ID       -> the pty list

        The zsh adapter, as it loads: `state --action begin` and
        `policy --field pty` in one start-up.

    redlog-relay.py detect --home DIR [--session ID] [--shell NAME]

        Once per shell, at its first prompt, in the background: which of the
        tool profiles' executables the shell's own PATH reaches, written as one
        small report per kind of shell for RedLog to display (#499). Nothing
        in this file reads a report back; what a command is recorded as never
        depends on what was found.

The event is written to `--event-out` as JSON, never to stdout: stdout belongs
to the command. `<event-out>.started` is created the moment the command is
launched, and is how the caller knows not to run the command a second time —
the difference between "the relay could not start" and "the command failed".

Exit status is the command's own, by the shell's conventions: 127 not found,
126 not executable, 128+N killed by signal N. A caller that reported the
relay's status instead would make every recorded failure a lie.

Standard library only, and no third-party anything: this runs on the
operator's machine, inside their shell, on every command.
"""
import errno
import base64
import json
import os
import re
import select
import shlex
import sys
sys.dont_write_bytecode = True
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from terminal_app import terminal_app_allowed
import time
import queue
import threading

DEFAULT_MAX_BYTES = 102400  # 100 KB per stream, as redlog-run has always used; the
# automatic path has ONE stream (stdout and stderr merged), so 100 KB in total

_TRACE_MAX_BYTES = 2 * 1024 * 1024


def _trace_target():
    """The debug log, when Settings > About > Debug log is on (same switch and
    file as redlog-session.py: ~/.redlog/debug-enabled -> ~/.redlog/debug.log).
    REDLOG_SESSION_TRACE=<file> overrides it. Decided once per process."""
    explicit = os.environ.get("REDLOG_SESSION_TRACE")
    if explicit:
        return explicit
    home = os.path.join(os.path.expanduser("~"), ".redlog")
    return os.path.join(home, "debug.log") if os.path.exists(os.path.join(home, "debug-enabled")) else None


_TRACE = _trace_target()


def trace(event, detail=""):
    """One line per completeness decision. Counts and verdicts only — never the
    command, its cwd or what it printed, so the file can be attached to an
    issue. A write failure is ignored: tracing must not change the command."""
    if not _TRACE:
        return
    try:
        import datetime
        try:
            if os.path.getsize(_TRACE) > _TRACE_MAX_BYTES:
                os.replace(_TRACE, _TRACE + ".1")
        except OSError:
            pass
        now = datetime.datetime.now(datetime.timezone.utc)
        stamp = now.strftime("%Y-%m-%dT%H:%M:%S.") + "%03dZ" % (now.microsecond // 1000)
        with open(_TRACE, "a") as out:
            out.write("%s relay %s %spid=%d\n" % (stamp, event, detail + " " if detail else "", os.getpid()))
    except (OSError, ImportError):
        pass

# `env FOO=bar cmd` — the assignments belong to the wrapper, not the command.
ASSIGNMENT = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*=")


class Stream:
    """One descriptor: everything through to the terminal, the first CAP bytes
    kept, and a count of what really passed.

    The count is of all of it. A record that says 64 bytes when 200 went by is
    worse than one that says nothing, because the operator believes it.
    """

    def __init__(self, source, sink, cap):
        self.source = source
        self.sink = sink
        self.cap = cap
        self.kept = bytearray()
        self.total = 0
        self.first_seen = None
        # Set once the command's record has been written and a background
        # writer is still on this descriptor: from then on the bytes belong to
        # the late-output sender, not to `kept`.
        self.late = None
        self.capture = None
        self.stream_name = None

    def pump(self):
        chunk = os.read(self.source.fileno(), 65536)
        if not chunk:
            return False
        observed = int(time.time() * 1000)
        if self.first_seen is None:
            self.first_seen = observed
        if self.sink is not None:
            try:
                self.sink.write(chunk)
                self.sink.flush()  # the operator watches a scan run, not a replay
            except (BrokenPipeError, ValueError, OSError):
                # `redlog-run nmap … | head -1` closes the far end. A plain
                # tool would die here; the relay stops writing and keeps
                # draining, so the command is not blocked and the event is
                # still written. The record outlives the pipe.
                self.sink = None
        if self.late is not None:
            self.late.feed(chunk, observed)
            return True
        self.total += len(chunk)
        if self.capture and self.capture.active:
            self.capture.feed(self.stream_name, chunk, observed)
            return True
        cap = max(self.cap, self.total) if self.capture and self.capture.enabled else self.cap
        room = cap - len(self.kept)
        if room > 0:
            self.kept.extend(chunk[:room])
        if self.capture:
            self.capture.maybe_start()
        return True

    def text(self):
        # Invalid UTF-8 becomes U+FFFD rather than an exception. The command
        # whose output is not text is exactly the one worth having recorded.
        return "" if self.capture and self.capture.active else self.kept.decode("utf-8", errors="replace")

    def truncated(self):
        return self.total > self.cap and not (self.capture and self.capture.active)


class LateOutput:
    """What a command's background jobs print after its record was written.

    `nmap -p- host &` returns the prompt at once and keeps printing for
    minutes. The relay used to wait for that to finish before the prompt could
    return (about ten seconds, then give up), and the record held whatever had
    arrived by then. The record has to be whole, so the body that existed when
    the prompt came back is `command_end`, marked `partial`, and everything
    after it is sent here as `command_output` chunks carrying the same
    command_id — attributed by the pty pair that was opened for that command,
    never by reading the bytes (FR-002). `command_end` is not edited: it is
    already in the chain.

    Chunks end on a line boundary so cleaning (colour, redrawn lines) does not
    cut an escape sequence in half. The identity is pinned when the late
    output begins; a project switch or a paused recording makes the server
    refuse, and refused bytes are counted, never replayed into another
    interval. Bytes are never lost silently: `dropped_bytes` on the final row.
    """

    FLUSH_BYTES = 16384
    FLUSH_SECONDS = 1.0
    STALE_PARTIAL_SECONDS = 5.0
    RETRY_MAX = 64

    def __init__(self, opts):
        self.foreground = opts.get("foreground", False)
        self.command_id = opts["command_id"]
        self.source = opts["source"]
        self.captured_by = opts["captured_by"]
        self.cap = max(4, min(int(opts["max_bytes"]), 65536))
        self.seq = 0
        self.kept_bytes = 0
        self.over_cap = 0
        self.dropped = 0
        self.truncated = False
        # The automatic path holds one pty for both descriptors, so it has one
        # buffer, "merged"; `redlog-run` has two pipes and keeps two.
        self.merged = bool(opts.get("merged"))
        self.names = ("merged",) if self.merged else ("stdout", "stderr")
        self.bufs = {name: bytearray() for name in self.names}
        self.since = dict.fromkeys(self.names, 0.0)
        self.source_since = dict.fromkeys(self.names, 0)
        self.pending = []
        self.client = self._client(opts)
        trace("late-start", "client=%s" % ("yes" if self.client else "no"))

    @staticmethod
    def _client(opts):
        from pathlib import Path

        try:
            directory = Path(terminal_home(opts)) / ".redlog"
            identity = json.loads((directory / "active-identity.json").read_text())
            client = {"engagement": identity["engagementId"], "dir": directory, "opener": None}
            if not LateOutput._read_endpoint(client):
                return None
            return client
        except (OSError, ValueError, KeyError, TypeError):
            return None

    @staticmethod
    def _read_endpoint(client):
        """The token and the port, as RedLog last wrote them. True when they
        were read and differ from what the client held: Settings moved the API
        or rotated the token since the last read (C3.2). Unreadable files keep
        what the client held."""
        try:
            token = (client["dir"] / "api-token").read_text().strip()
            url = "http://127.0.0.1:%d/api/events" % int((client["dir"] / "api-port").read_text())
        except (OSError, ValueError):
            return False
        if client.get("token") == token and client.get("url") == url:
            return False
        client["token"], client["url"] = token, url
        return True

    def feed(self, stream_name, chunk):
        if not terminal_app_allowed():
            self.dropped += len(chunk) + sum(len(b) for b in self.bufs.values())
            self.bufs = {name: bytearray() for name in self.names}
            self.pending.clear()
            return
        buf = self.bufs[stream_name]
        if not buf:
            self.since[stream_name] = time.time()
            self.source_since[stream_name] = getattr(self, "observed", int(time.time() * 1000))
        buf.extend(chunk)
        if len(buf) >= min(self.FLUSH_BYTES, self.cap):
            self.flush(stream_name)

    def tick(self):
        now = time.time()
        for name, buf in self.bufs.items():
            if not buf:
                continue
            age = now - self.since[name]
            if (age >= self.FLUSH_SECONDS and b"\n" in buf) or age >= self.STALE_PARTIAL_SECONDS:
                self.flush(name, whole=age >= self.STALE_PARTIAL_SECONDS)
        self.retry()

    def flush(self, name, whole=False):
        buf = self.bufs[name]
        if not buf:
            return
        while buf:
            ceiling = min(len(buf), self.cap)
            cut = ceiling if whole or ceiling == self.cap else buf.rfind(b"\n", 0, ceiling) + 1
            if cut <= 0:
                return
            # The reader's text must not acquire a replacement character just
            # because a valid UTF-8 codepoint crossed a segment boundary.
            while cut < len(buf) and buf[cut] & 0xC0 == 0x80 and cut > 0:
                cut -= 1
            if cut <= 0:
                cut = ceiling  # arbitrary binary, byte counts remain exact
            raw = bytes(buf[:cut])
            del buf[:cut]
            self.since[name] = time.time()
            self.kept_bytes += len(raw)
            self.seq += 1
            chunk = {
                "seq": self.seq, "stream": name, "bytes": len(raw),
                "source_timestamp": self.source_since[name],
                "output_body": {"data": base64.b64encode(raw).decode("ascii"), "encoding": "base64", "size": len(raw), "sha256": ""},
                # Merged text rides in `stdout`, marked, with no `stderr` key
                # at all: an empty one would say stderr printed nothing.
                "stdout" if self.merged else name: clean(raw.decode("utf-8", errors="replace")),
                "final": False,
            }
            if self.merged:
                chunk["stdout_stderr"] = "merged"
            self.pending.append(self._payload(chunk))
            self.retry()
            if not whole and len(buf) < min(self.FLUSH_BYTES, self.cap):
                return

    def _payload(self, extra):
        data = {
            "subtype": "command_output", "command_id": self.command_id, "late": not self.foreground,
            "captured_by": self.captured_by, "timestamp": getattr(self, "observed", int(time.time() * 1000)),
        }
        if self.foreground:
            data["streamed"] = True
        if self.source:
            data["source"] = self.source
        data["source_timestamp"] = data["timestamp"]
        data.update(extra)
        return {"agent_type": "shell", "data": data}

    def retry(self):
        while self.pending:
            verdict = self._send(self.pending[0])
            if verdict == "failed":
                if len(self.pending) > self.RETRY_MAX:
                    self._drop(self.pending.pop(0))
                return
            sent = self.pending.pop(0)
            if verdict != "accepted":
                self._drop(sent)

    def _drop(self, payload):
        self.dropped += int(payload["data"].get("bytes", 0))

    def _send(self, payload):
        if not terminal_app_allowed():
            return "refused"
        if not self.client:
            return "refused"
        try:
            import urllib.error
            import urllib.request
        except ImportError:
            # Python was upgraded or removed under a command that was running.
            # Counted as dropped; the terminal goes on.
            return "refused"

        if self.client["opener"] is None:
            self.client["opener"] = urllib.request.build_opener(urllib.request.ProxyHandler({}))
        body = json.dumps(payload).encode()
        # The token and the port are read before every send, as the shell
        # hooks and the outbox sender do: after a move, whatever binds the
        # freed old port must not be handed the token (C3.2 review). A 401 or
        # no answer is followed by one more read, for a rotation or a move
        # that landed between the read and the send; the second try is made
        # only when the files changed. A refused row was not stored, and a
        # replayed command+seq is acknowledged as its duplicate.
        self._read_endpoint(self.client)
        for attempt in (0, 1):
            request = urllib.request.Request(
                self.client["url"], body,
                {"Content-Type": "application/json", "Authorization": "Bearer " + self.client["token"],
                 "X-Redlog-Engagement": self.client["engagement"]})
            try:
                with self.client["opener"].open(request, timeout=1) as response:
                    result = json.load(response)
                return "paused" if result.get("recording") is False else "accepted"
            except urllib.error.HTTPError as error:
                # The row may have committed before a lost response; a replayed
                # command+seq is acknowledged by the API as its duplicate.
                if error.code == 409:
                    try:
                        if json.load(error).get("error") == "Duplicate event (dedup window)":
                            return "accepted"
                    except (ValueError, OSError):
                        pass
                if error.code == 401 and attempt == 0 and self._read_endpoint(self.client):
                    continue
                return "refused"
            except Exception:
                if attempt == 0 and self._read_endpoint(self.client):
                    continue
                return "failed"
        return "failed"

    def finish(self):
        for name in self.names:
            self.flush(name, whole=True)
        # Settle data before constructing the summary: retries can still be
        # refused or dropped, and a summary frozen earlier would undercount it.
        for _ in range(3):
            self.retry()
            if not self.pending:
                break
            time.sleep(0.1)
        unsent = len(self.pending)
        for payload in self.pending:
            self._drop(payload)
        self.pending.clear()
        self.observed = int(time.time() * 1000)
        self.seq += 1
        last = {
            "seq": self.seq, "stream": "merged" if self.merged else "both", "final": True, "bytes": 0,
            "late_bytes": self.kept_bytes, "truncated": self.truncated or self.dropped > 0,
            "over_cap_bytes": self.over_cap, "dropped_bytes": self.dropped,
        }
        if self.merged:
            last["stdout_stderr"] = "merged"
        self.pending.append(self._payload(last))
        self.retry()
        trace("late-end", "kept=%d dropped=%d over_cap=%d truncated=%s unsent=%d" % (
            self.kept_bytes, self.dropped, self.over_cap, self.truncated, unsent))

    def stream_tap(self, name):
        late = self

        class Tap:
            def feed(self, chunk, observed=None):
                if observed is not None:
                    late.observed = observed
                late.feed(name, chunk)
        return Tap()


class ForegroundOutput:
    """Bounded asynchronous transport: network stalls never block the PTY pump.

    Small commands keep the existing inline path. After 16 KiB or one second,
    the retained prefix and following bytes move to the same ordered output
    records used for background jobs. Refused/paused bytes are never replayed.
    """
    WAITING_BYTES = 64 * 65536

    def __init__(self, opts, streams):
        self.streams = streams
        self.sender = LateOutput({**opts, "foreground": True, "max_bytes": 65536})
        self.enabled = bool(self.sender.client and opts.get("command_id"))
        self.active = False
        self.started = time.monotonic()
        self.threshold = min(16384, max(1, int(opts["max_bytes"])))
        # Bounded by bytes, not by reads: one read is 64 KB or, from a pty on
        # macOS, about 1 KB.
        self.pending = queue.Queue()
        self.fed = self.taken = 0  # one writer each: the pump, and `drain`
        self.stopping = threading.Event()
        self.thread = None
        self.dropped = 0
        for name, stream in streams.items():
            stream.capture = self
            stream.stream_name = name

    def maybe_start(self):
        if not self.enabled or self.active:
            return
        size = sum(stream.total for stream in self.streams.values())
        if size == 0 or (size < self.threshold and time.monotonic() - self.started < 1):
            return
        # An identity/token file is not proof that a receiver is listening.
        # Do not discard the bounded inline record for a dead local port:
        # the shell can still spool that record. This bounded loopback
        # connection check has a 5 ms ceiling, not the HTTP retry deadline.
        import errno
        try:
            # Python may have been upgraded or removed since this process
            # started. Without these the record stays inline, and the bytes go
            # on to the terminal.
            import socket
            import urllib.request  # noqa: F401 - what `_send` will need
            from urllib.parse import urlsplit
            port = urlsplit(self.sender.client['url']).port
            with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as probe:
                probe.setblocking(False)
                status = probe.connect_ex(('127.0.0.1', port))
                ready = status == 0 or (status in (errno.EINPROGRESS, errno.EWOULDBLOCK)
                    and bool(select.select([], [probe], [], 0.005)[1])
                    and probe.getsockopt(socket.SOL_SOCKET, socket.SO_ERROR) == 0)
        except (OSError, ValueError, TypeError, ImportError):
            ready = False
        if not ready:
            self.enabled = False
            for stream in self.streams.values():
                del stream.kept[stream.cap:]
            return
        self.active = True
        self.thread = threading.Thread(target=self.drain, daemon=True)
        self.thread.start()
        for name, stream in self.streams.items():
            raw = bytes(stream.kept)
            # The initial read can exceed a deliberately tiny preview budget.
            # pump supplies that read separately (below); never claim its lost
            # suffix was streamed just because the prefix was.
            self.feed(name, raw, stream.first_seen)
            self.dropped += stream.total - len(raw)
            stream.kept.clear()

    def feed(self, name, raw, observed=None):
        if not raw:
            return
        if self.fed - self.taken + len(raw) > self.WAITING_BYTES:
            self.dropped += len(raw)
            return
        self.fed += len(raw)
        self.pending.put_nowait((name, raw, observed if observed is not None else int(time.time() * 1000)))

    def tick(self):
        self.maybe_start()

    def drain(self):
        while not self.stopping.is_set() or not self.pending.empty():
            try:
                name, raw, observed = self.pending.get(timeout=0.1)
            except queue.Empty:
                self.sender.tick()
                continue
            self.taken += len(raw)
            self.sender.observed = observed
            self.sender.feed(name, raw)
            self.sender.tick()
        self.sender.dropped += self.dropped
        self.sender.finish()

    def finish(self):
        if not self.active:
            return
        self.stopping.set()
        self.thread.join(timeout=4)
        if self.thread.is_alive():
            trace("foreground-unfinished", "pending=%d dropped=%d" % (self.pending.qsize(), self.dropped))

    def stream_tap(self, name):
        capture = self
        class Tap:
            def feed(self, chunk, observed=None):
                capture.feed(name, chunk, observed)
        return Tap()


def run(argv):
    import subprocess

    opts, command = parse(argv)
    normalise(opts)
    if not command:
        sys.stderr.write("redlog-relay: expected a command\n")
        return 2

    cap = opts["max_bytes"]
    started_at = time.time()
    # Before the attempt, not after it. The marker says "the relay has taken
    # this command", which is what the caller needs in order not to run it a
    # second time — including when it could not be started at all, because the
    # relay has already said so on the terminal in the shell's own words. The
    # marker's absence means the relay never got this far, and only then is
    # falling back to running the command unrecorded the right thing.
    touch(opts["event_out"] + ".started")
    try:
        proc = subprocess.Popen(
            command,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            # stdin is left alone: the command keeps the terminal it was
            # given, which is what makes it still interactive.
        )
    except FileNotFoundError:
        sys.stderr.write("redlog-relay: %s: command not found\n" % command[0])
        return emit(opts, 127, started_at, None, None)
    except OSError as exc:  # not executable, a directory, ETXTBSY, ENOMEM…
        sys.stderr.write("redlog-relay: %s: %s\n" % (command[0], exc.strerror or exc))
        return emit(opts, 126, started_at, None, None)

    out = Stream(proc.stdout, sys.stdout.buffer, cap)
    err = Stream(proc.stderr, sys.stderr.buffer, cap)
    capture = ForegroundOutput(opts, {"stdout": out, "stderr": err})
    live = {proc.stdout.fileno(): out, proc.stderr.fileno(): err}
    while live:
        ready, _, _ = select.select(list(live), [], [], 0.2)
        capture.tick()
        for fd in ready:
            stream = live[fd]
            try:
                alive = stream.pump()
            except OSError:
                alive = False
            if not alive:
                del live[fd]
    capture.finish()
    code = proc.wait()
    if code < 0:  # killed by a signal; report it as the shell does
        code = 128 + (-code)
    return emit(opts, code, started_at, out, err)


def touch(path):
    try:
        with open(path, "wb"):
            pass
    except OSError:
        pass


PAGER_NAMES = ("PAGER", "GIT_PAGER", "MANPAGER", "SYSTEMD_PAGER")


def write_pager_wrappers(work_dir):
    """One small script per pager variable, in the work directory.

    A diverted command's stdout and stderr are a pseudo-terminal the relay
    reads, so a pager started on them draws a page nobody can read a key for.
    The adapters used to point the four variables at `cat`; they now point
    them at these scripts, which run the operator's own pager on the real
    terminal (`pager` mode), where it works as it does without RedLog. What it
    shows is not recorded, and `finish` says so.

    The scripts restore the operator's values first: this process was started
    before the adapter switched the variables, so `os.environ` still holds them.
    A value is one word with no whitespace, which is why the variable is a file
    path. No scripts, and so `cat`, where one could not run: a path with
    whitespace, a `noexec` mount, Windows. Whatever goes wrong here is
    swallowed — unrecorded paging is fine, a relay that does not start is not.
    """
    if sys.platform == "win32" or not work_dir:
        return
    work_dir = os.path.abspath(work_dir)
    if re.search(r"\s", work_dir):
        return
    written = []
    try:
        # `os.ST_NOEXEC` is not defined everywhere (not in macOS's Python),
        # and where it is not, the adapter's own `-x` test is what notices.
        if os.statvfs(work_dir).f_flag & getattr(os, "ST_NOEXEC", 0):
            return
        restore = []
        for name in PAGER_NAMES:
            if name in os.environ:
                restore.append("%s=%s; export %s" % (name, shlex.quote(os.environ[name]), name))
            else:
                restore.append("unset %s" % name)
        me = os.path.abspath(__file__)
        for name in PAGER_NAMES:
            path = os.path.join(work_dir, "pager-" + name)
            body = "#!/bin/sh\n%s\nexec %s %s pager %s %s \"$@\"\n" % (
                "\n".join(restore), shlex.quote(sys.executable), shlex.quote(me),
                name, shlex.quote(work_dir))
            written.append(path)
            fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o700)
            with os.fdopen(fd, "wb") as fh:
                fh.write(os.fsencode(body))
            os.chmod(path, 0o700)
    except Exception:
        for path in written:
            try:
                os.unlink(path)
            except OSError:
                pass


def pager_command(name):
    """The operator's own pager for NAME, from the environment as they set it."""
    env = os.environ
    if name == "GIT_PAGER":
        if "GIT_PAGER" in env:
            return env["GIT_PAGER"]
        try:
            import subprocess
            done = subprocess.run(["git", "var", "GIT_PAGER"], stdin=subprocess.DEVNULL,
                                  stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=2)
            if done.returncode == 0:
                return os.fsdecode(done.stdout).rstrip("\n")
        except Exception:
            pass
        return env.get("PAGER", "less")
    if name == "MANPAGER":
        return env["MANPAGER"] if "MANPAGER" in env else env.get("PAGER", "less -sR")
    if name == "SYSTEMD_PAGER":
        return env["SYSTEMD_PAGER"] if "SYSTEMD_PAGER" in env else env.get("PAGER", "less")
    return env.get("PAGER", "less")


def pager_mode(argv):
    """Run the operator's pager on the real terminal, or `cat` if there is none.

    `cat` is what the adapters used before: the content flows to the relay and
    is recorded. It is also the answer to an operator whose own pager is `cat`
    or empty, and to a command with no controlling terminal.
    """
    name = argv[0] if argv else "PAGER"
    work_dir = argv[1] if len(argv) > 1 else ""
    args = argv[2:]
    command = pager_command(name)
    if command.strip() in ("", "cat"):
        os.execvp("cat", ["cat"] + args)
    try:
        tty = os.open("/dev/tty", os.O_WRONLY)
    except OSError:
        os.execvp("cat", ["cat"] + args)
    if work_dir:
        touch(os.path.join(work_dir, "paged"))
    os.dup2(tty, 1)
    os.dup2(tty, 2)
    os.close(tty)
    os.execv("/bin/sh", ["sh", "-c", command + ' "$@"', "redlog-pager"] + args)


def emit(opts, code, started_at, out, err):
    # `out`/`err` are None when the command never started. The difference
    # between "it produced nothing" and "nothing was ever held" is the whole
    # of Principle VI, so it is said in the record and not left to be
    # inferred from an empty string.
    held = out is not None or err is not None
    cut = [
        "%s:%d" % (name, stream.cap)
        for name, stream in (("stdout", out), ("stderr", err))
        if stream is not None and stream.truncated()
    ]
    if not held:
        completeness, disposition = "metadata-only", "not-captured"
    elif cut:
        completeness, disposition = "truncated", "captured"
    else:
        completeness, disposition = "complete", "captured"

    event = {
        "exit_code": code,
        "duration_sec": int(time.time() - started_at),
        "cwd": wire_text(opts["cwd"]),
        "stdout": out.text() if out else "",
        "stderr": err.text() if err else "",
        "stdout_bytes": out.total if out else 0,
        "stderr_bytes": err.total if err else 0,
        "stdout_truncated": bool(out and out.truncated()),
        "stderr_truncated": bool(err and err.truncated()),
        "captured_by": opts["captured_by"],
        # The correlation key the caller minted. The relay never invents one:
        # `command_start` has already gone out carrying it, and an id made
        # here would correlate with nothing.
        "command_id": opts["command_id"],
        "completeness": completeness,
        "output_disposition": disposition,
        "limit_hit": ",".join(cut) if cut else None,
    }
    seen = [stream.first_seen for stream in (out, err) if stream and stream.first_seen is not None]
    if seen:
        event["output_started_at"] = min(seen)
    if out and out.capture and out.capture.active:
        event["output_streamed"] = True
        event["completeness"] = "partial"
        event["output_stream_dropped"] = out.capture.dropped + out.capture.sender.dropped
        event.pop("stdout", None); event.pop("stderr", None)
    # Written whole, then moved into place: a caller that reads a half-written
    # event would record a command that did not happen. If the write fails the
    # caller falls back to bare metadata, as it always has — losing the body is
    # survivable, losing the exit code is not, and the shell already holds that.
    write_json(opts["event_out"], event)
    trace("run-emit", "exit=%d completeness=%s disposition=%s stdout_bytes=%d stderr_bytes=%d limit_hit=%s" % (
        code, completeness, disposition, event["stdout_bytes"], event["stderr_bytes"], event["limit_hit"] or "-"))
    return code


def parse(argv):
    opts = {
        "event_out": None,
        "max_bytes": DEFAULT_MAX_BYTES,
        "cwd": os.getcwd(),
        "captured_by": "redlog-relay",
        "command_id": None,
        "stdout_part": None,
        "stderr_part": None,
        "exit_code": "0",
        "duration_sec": "0",
        "drain_timeout": "5",
        "source": None,
        "command_line": "",
        "field": None,
        "home": None,
        "session": None,
        "action": None,
        "engagement": None,
        "operator": None,
        "mode": None,
        "reason": "operator",
        "format": "json",
        "command": None,
        "dir": None,
        "err_fd": "2",
        "owner": None,
        "notify": None,
        "shell": None,
        "ctl": None,
    }
    flags = {
        "--shell": "shell",
        "--dir": "dir",
        "--ctl": "ctl",
        "--err-fd": "err_fd",
        "--owner": "owner",
        "--notify": "notify",
        "--event-out": "event_out",
        "--max-bytes": "max_bytes",
        "--cwd": "cwd",
        "--captured-by": "captured_by",
        "--command-id": "command_id",
        "--stdout-part": "stdout_part",
        "--stderr-part": "stderr_part",
        "--exit-code": "exit_code",
        "--duration-sec": "duration_sec",
        "--drain-timeout": "drain_timeout",
        "--source": "source",
        "--command-line": "command_line",
        "--field": "field",
        "--home": "home",
        "--session": "session",
        "--action": "action",
        "--engagement": "engagement",
        "--operator": "operator",
        "--mode": "mode",
        "--reason": "reason",
        "--format": "format",
        "--command": "command",
    }
    i = 0
    while i < len(argv):
        token = argv[i]
        if token == "--":
            return opts, argv[i + 1:]
        if token in flags:
            opts[flags[token]] = argv[i + 1]
            i += 2
            continue
        raise SystemExit("redlog-relay: unknown option %s" % token)
    return opts, []


def normalise(opts):
    try:
        opts["max_bytes"] = max(0, int(opts["max_bytes"]))
    except (TypeError, ValueError):
        opts["max_bytes"] = DEFAULT_MAX_BYTES
    return opts


# ── The automatic path ──────────────────────────────────────────────────────
#
# `redlog-run` hands the relay a command to launch. The zsh adapter cannot: it
# diverts the SHELL's own descriptors in `preexec` and restores them in
# `precmd`, so the command keeps the terminal, its stdin and its job control
# (research.md D1, measured in O1). What flows past is then just bytes, and
# the relay's job is to let them through, keep a bounded copy, and say when it
# has finished draining — O2's contract: `command_end` is emitted after the
# component that owns the bytes has drained, not by a `precmd` racing it.


def same_file(fd_a, fd_b):
    """Are two descriptors the same terminal or file? A pty is one device node
    however it was opened, so the shell's fd 1 and fd 2 on one terminal compare
    equal; a pipe and a log file, or two pipes, do not."""
    import stat
    try:
        a, b = os.fstat(fd_a), os.fstat(fd_b)
    except OSError:
        return False
    if (a.st_dev, a.st_ino) == (b.st_dev, b.st_ino):
        return True
    return stat.S_ISCHR(a.st_mode) and stat.S_ISCHR(b.st_mode) and a.st_rdev == b.st_rdev


def notify_shell(opts):
    # A shell that cannot wait without starting a process (bash 3.2: `read -t`
    # takes whole seconds, and a `sleep` is a foreground job that Ctrl-C lands
    # on) opens a FIFO read-write, and is woken by one byte here. Best effort:
    # a shell that gave up has closed it, and polling `pts` still works.
    if opts["notify"]:
        try:
            fd = os.open(opts["notify"], os.O_WRONLY | os.O_NONBLOCK)
            try:
                os.write(fd, b"1\n")
            finally:
                os.close(fd)
        except OSError:
            pass


def window_size(path="/dev/tty"):
    """The real terminal's size as the 8 bytes TIOCSWINSZ takes, or None."""
    # Imported here, not at the top: `classify` and `finish` run wherever
    # Python does, and these two modules exist only on POSIX.
    import fcntl
    import termios
    try:
        fd = os.open(path, os.O_RDONLY | os.O_NOCTTY)
    except OSError:
        return None
    try:
        return fcntl.ioctl(fd, termios.TIOCGWINSZ, b"\0" * 8)
    except OSError:
        return None
    finally:
        os.close(fd)


def pty_pipe(argv):
    """Pass the command's stdout and stderr through to the real terminal, keep
    a bounded copy, and report at EOF — through ONE pseudo-terminal that both
    descriptors are pointed at, which is what the command is given instead of
    a pipe.

    A pipe tells the command that nobody is watching: `isatty` is false, `ls`
    prints one name a line and no colour, `git` drops its colour, Python's
    `get_terminal_size` raises ENOTTY. The operator sees a different shell with
    the recorder on (issue #288, measured in test/zsh-transparency.pty.test.ts).
    A pseudo-terminal answers all of that the way the real one does, and it
    leaves everything that matters to `nc` alone: only the command's stdout and
    stderr are given one. Its stdin stays the real terminal, so job control and
    Ctrl-C and Ctrl-Z go where they always went.

    One, not two (#849). With a pty per descriptor the kernel kept each queue
    in order but nothing kept the two in order against each other, and the read
    loop took stdout first: `echo a; echo b >&2; echo c` showed `a c b`. One
    pty is the terminal's own merge, which is what the operator's terminal
    does anyway, so the order on screen is the order written. The cost is
    honest and recorded: the two can no longer be told apart, so the row says
    `stdout_stderr: "merged"` and has no stderr keys at all.

    The adapters read TWO lines from `pts` and point fd 1 at the first and fd 2
    at the second; an open shell keeps the adapter it loaded. Both lines are
    the same slave path here, so that adapter, unchanged, makes fd 1 and fd 2
    one device.

    That is only faithful when the shell's own fd 1 and fd 2 are one file (the
    terminal). Started with them as `--err-fd` and fd 1, the relay compares the
    two; if they differ (`exec 2>>log`, stdout a pipe) it makes no pty and
    writes `pts` with one line, which both adapters read as "the relay did not
    come up", and the command runs on the shell's own descriptors.

    The hand-over: this process makes the pair and says where the slave side
    is; the shell opens it and says so. Keep our slave copies until the shell
    signals completion AND queued output has been drained: macOS flushes unread
    master data when the last slave closes. A short command may already have
    closed its copies before this process even observes the hand-over. Once
    drained, release ours so remaining writers can still determine real EOF.
    """
    # A process group of our own. The adapters start this from a command
    # substitution so that the shell's `$!` and job list stay the operator's
    # (#851), which leaves it in the group it was forked in. Job control used
    # to give it one; without it, a Ctrl-C at a loop the shell itself runs
    # (`while :; do …; done`) is delivered to the shell's group and would end
    # the relay in the middle of the command it is holding. Already a group
    # leader, or not allowed to be one: either way there is nothing to do.
    try:
        os.setpgid(0, 0)
    except OSError:
        pass
    # Nothing past stderr is ours. bash starts the relay from its DEBUG trap,
    # which runs after the shell has made the pipe of `a | b` and before it
    # forks either side, so the relay is born holding that pipe's write end and
    # `b` never sees EOF: `echo x | cat` hung the prompt. The shell cannot name
    # the descriptor, so the relay lets go of everything it was not handed.
    # `--err-fd` is 3 by contract; the pty pairs are opened below, after this.
    os.closerange(4, 4096)
    return pty_relay(normalise(parse(argv)[0]))


def open_wake(directory):
    """A FIFO in the work directory the shell writes a byte to when it has
    written `opened` or `closed`, so that neither is found by polling: the
    prompt waits for the part this process writes after `closed`, and the poll
    below was up to 50 ms of every recorded command (#25). Read-write, so it
    never reads as closed. None where there can be no FIFO; the files are
    polled for as well, and an adapter from before this writes only those."""
    path = os.path.join(directory, "wake")
    try:
        # `done` is the same the other way: see `write_part`.
        os.mkfifo(os.path.join(directory, "done"), 0o600)
        os.mkfifo(path, 0o600)
        return os.open(path, os.O_RDWR | os.O_NONBLOCK)
    except (OSError, AttributeError):
        return None


def write_part(directory, payload):
    """The record of what the command printed, and word of it to a prompt that
    is waiting. Opening `done` fails while nobody waits, which is fine: a
    prompt looks for the part itself before it waits, and after."""
    write_json(os.path.join(directory, "stdout.json"), payload)
    try:
        fd = os.open(os.path.join(directory, "done"), os.O_WRONLY | os.O_NONBLOCK)
    except OSError:
        return
    try:
        os.write(fd, b"1\n")
    except OSError:
        pass
    finally:
        os.close(fd)


def wait_ready(fds, wake, timeout):
    """`select` on the masters, cut short by the shell's wake. What is returned
    is the masters alone: a wake says "look", not what there is to see."""
    ready = select.select(fds + ([wake] if wake is not None else []), [], [], timeout)[0]
    if wake is not None and wake in ready:
        try:
            os.read(wake, 64)
        except OSError:
            pass
        ready = [fd for fd in ready if fd != wake]
    return ready


def pty_relay(opts, warm=None):
    """One command's relay, from options already parsed: what `pty_pipe`
    describes. `warm` is a relay started before its command: `hold` is called
    when everything that does not depend on the command is ready, and returns
    once there is one, with its options (None: there will be none); `answer` is
    called with the slave's path, in place of the `--notify` byte, once the
    shell may go on."""
    import fcntl
    import termios
    directory = opts["dir"]
    err_fd = int(opts["err_fd"])
    same_output = same_file(1, err_fd)
    if err_fd > 2:
        try:
            os.close(err_fd)
        except OSError:
            pass
    if not same_output:
        # One line, so `pts` is not empty (the adapters wait for that) and
        # the second line they require is missing.
        write_text(os.path.join(directory, "pts"), "refused")
        notify_shell(opts)
        trace("pty-refused", "stdout and stderr are not one file")
        return 1
    opts["merged"] = True

    master, slave = os.openpty()
    # Bytes go through unchanged. The slave would otherwise turn every \n
    # into \r\n on its way to the master, and the real terminal does the
    # same again on the way out — the record would hold bytes the command
    # never wrote.
    attrs = termios.tcgetattr(slave)
    attrs[1] &= ~termios.OPOST
    termios.tcsetattr(slave, termios.TCSANOW, attrs)
    names = [os.ttyname(slave)] * 2
    # Before the shell is told it may go on: it reads these when it switches
    # the pager variables, right after it opens the pty.
    write_pager_wrappers(directory)
    wake = open_wake(directory)
    if warm is not None:
        opts = warm.hold(opts)
        if opts is None:
            return 0
    # "merged" is the stream's name; its part file is `stdout.json`.
    legs = [{
        "name": "merged",
        "master": master,
        "slave": slave,
        "stream": Stream(os.fdopen(master, "rb", buffering=0, closefd=False), sys.stdout.buffer, opts["max_bytes"]),
    }]

    def sync_size():
        size = window_size()
        if size is None:
            return
        for leg in legs:
            try:
                fcntl.ioctl(leg["master"], termios.TIOCSWINSZ, size)
            except OSError:
                pass

    sync_size()
    if warm is None:
        write_text(os.path.join(directory, "pts"), "\n".join(names))
        notify_shell(opts)
    else:
        warm.answer(names[0])
    # After the shell may go on: this reads three files, and the operator need
    # not wait for that. Nothing is read from the pty before the loop below.
    capture = ForegroundOutput(opts, {leg["name"]: leg["stream"] for leg in legs})

    # The shell is slow to say it has opened them, or has died; either way
    # this must not wait for ever.
    opened = os.path.join(directory, "opened")
    closed = os.path.join(directory, "closed")
    # The shell, by pid. Both adapters start the relay from a command
    # substitution, so that it is not a job of the shell (#851), and name the
    # shell with `--owner`: the substitution's subshell is gone at once, and
    # the parent would then read as "the owner died" and close the ptys under
    # the command, or be pid 1, which may not even be asked. The parent is the
    # default for a caller that starts it as its own child.
    owner = int(opts["owner"]) if opts["owner"] else os.getppid()
    late = None
    released_at = None
    deadline = time.time() + float(opts["drain_timeout"])
    while not os.path.exists(opened):
        if time.time() > deadline:
            return 1
        wait_ready([], wake, 0.005)
    while legs:
        if late is None:
            capture.tick()
        # Also notice the file-based completion signal promptly. Waiting a
        # quarter second here would add that delay to every short command.
        ready = wait_ready([leg["master"] for leg in legs], wake, 0.05)
        # A resize while a command is running: the shell's own terminal is
        # resized, and only the foreground process group is told. This
        # process is not in it, so it looks.
        sync_size()
        retry_read = False
        for leg in list(legs):
            if leg["master"] not in ready:
                continue
            try:
                alive = leg["stream"].pump()
            except OSError as error:
                if error.errno != errno.EIO:
                    raise
                alive = False
            if not alive:
                # While we retain a slave, an EOF/EIO cannot be the final
                # stream boundary. Drain first, then release it below.
                if leg["slave"] is not None:
                    retry_read = True
                    continue
                # A transient read-side hangup is not a command boundary.
                # Closing the master here makes the shell's next write fail
                # with EIO. The adapter signals completion after restoring
                # its descriptors; a dead owner also ends the interval.
                if os.path.isdir(directory) and not os.path.exists(closed):
                    try:
                        os.kill(owner, 0)
                    except ProcessLookupError:
                        pass
                    else:
                        retry_read = True
                        continue
                legs.remove(leg)
                os.close(leg["master"])
                # A suspended/background job may still write after the shell
                # times out its drain and removes the work directory. Keep
                # forwarding until EOF, but do not recreate retired evidence.
                # A leg whose record was already written as a snapshot is not
                # written again: what came after went out as chunks.
                if leg["stream"].late is None and os.path.isdir(directory):
                    write_part(directory, {
                        "stream": leg["name"],
                        "text": leg["stream"].text(),
                        "bytes": leg["stream"].total,
                        "truncated": leg["stream"].truncated(),
                        "streamed": capture.active,
                        "observed_at": leg["stream"].first_seen,
                        "cap": opts["max_bytes"],
                    })
        if not ready:
            completed = os.path.exists(closed) or not os.path.isdir(directory)
            if not completed:
                try:
                    os.kill(owner, 0)
                except ProcessLookupError:
                    completed = True
            if completed:
                # The empty poll above may predate completion: the command
                # can write and close while this process is descheduled.
                # Observe the boundary first, THEN prove its queue is empty.
                if select.select([leg["master"] for leg in legs], [], [], 0)[0]:
                    continue
                # No queued bytes remain, and the foreground command cannot
                # produce more. Closing our copies now cannot flush its body.
                # If a background writer survives, keep forwarding until EOF
                # or the caller retires this interval after its drain timeout.
                for leg in legs:
                    if leg["slave"] is not None:
                        os.close(leg["slave"])
                        leg["slave"] = None
                        released_at = released_at or time.time()
        # A leg that is still open a moment after we let go of our slave has a
        # writer that is not the foreground command: a background job. Record
        # what the command printed up to now, so the prompt is not held for it,
        # and send the rest as it comes. A leg with no writer reads EOF at once
        # and takes the normal path above; the grace keeps a snapshot from
        # being written for it.
        if legs and released_at and late is None and time.time() - released_at > 0.3 \
                and os.path.isdir(directory):
            late = capture if capture.active else LateOutput(opts)
            for leg in legs:
                stream = leg["stream"]
                write_part(directory, {
                    "stream": leg["name"],
                    "text": stream.text(),
                    "bytes": stream.total,
                    "truncated": stream.truncated(),
                    "streamed": capture.active,
                    "observed_at": stream.first_seen,
                    "cap": opts["max_bytes"],
                    "background": True,
                })
                stream.late = late.stream_tap(leg["name"])
            trace("late-snapshot", "legs=%d" % len(legs))
        if late is not None:
            late.tick()
        if retry_read:
            time.sleep(0.01)
    if late is not None:
        late.finish()
    elif capture.active:
        capture.finish()
    return 0


# ── The warm relay (#25) ────────────────────────────────────────────────────
#
# Starting python3 and compiling this file was ~60 ms in front of every recorded
# command, on the operator's prompt. So each shell starts it once, behind its
# first prompt, and this process keeps one relay ahead: forked, its pty and its
# directory made, waiting for the command it is for. What a command gets is
# unchanged: a relay process and a pty of its own, its id known before its
# first byte, EOF when its last writer has closed.
#
# The control directory, `redlog-relay.<shell pid>.<random>.ctl` in $TMPDIR:
#   req  FIFO, the shell writes one JSON line: {"command_id", "max_bytes",
#        "pagers": {name: value}}, or {"quit": true}
#   rep  FIFO, the relay answers `<command id> <relay pid> <slave path>
#        <work directory>`, or `-` where the shell must start its own
#   tty  the terminal this process was started on, written last: it is ready.
#        The shell compares its own fd 1 and 2 with it before every request,
#        because a relay can only write where this process could.
# Both FIFOs are held open read-write here, so a line written to one waits for
# its reader and neither side blocks on opening it. The waiting relay reads
# `req` itself, and tells this process, which then forks the next.
#
# Neither holds any command's output. When they are gone, or anything about
# them is in doubt, the shell starts a `pty` relay as it always did.


class OwnerWatch:
    """Ends the wait when the shell goes, so that the terminal it was closed in
    is not held open by this process: a kqueue on macOS and the BSDs, a pidfd
    on Linux. `poll` is how long a wait may be where there is neither."""

    def __init__(self, pid):
        self.pid = pid
        self.fd = self.kq = None
        try:
            if hasattr(select, "kqueue"):
                self.kq = select.kqueue()
                self.kq.control([select.kevent(pid, filter=select.KQ_FILTER_PROC,
                                               flags=select.KQ_EV_ADD, fflags=select.KQ_NOTE_EXIT)], 0, 0)
                self.fd = self.kq.fileno()
            elif hasattr(os, "pidfd_open"):
                self.fd = os.pidfd_open(pid)
        except OSError:
            self.fd = self.kq = None
        self.poll = 0.5 if self.fd is None else 30

    def alive(self):
        try:
            os.kill(self.pid, 0)
            return True
        except ProcessLookupError:
            return False
        except OSError:
            return True


def load_for_forks():
    """Everything a relay may import while its command runs. This process is as
    old as its shell, and an upgrade of Python in between takes the standard
    library away: an import in a fork then fails in the middle of a command,
    and with it went the rest of the output. Returns the library's own file,
    to see whether it is still there (None where there is no such file)."""
    import datetime  # noqa: F401
    import encodings.ascii  # noqa: F401
    import encodings.idna  # noqa: F401
    import encodings.latin_1  # noqa: F401
    import fcntl  # noqa: F401
    import http.client  # noqa: F401
    import pathlib  # noqa: F401
    import plistlib  # noqa: F401 - terminal_app.py
    import shutil  # noqa: F401
    import socket  # noqa: F401
    import stat  # noqa: F401
    import subprocess  # noqa: F401
    import termios  # noqa: F401
    import urllib.error  # noqa: F401
    import urllib.parse  # noqa: F401
    import urllib.request  # noqa: F401
    library = getattr(os, "__file__", None)
    return library if library and os.path.exists(library) else None


class WarmRelay:
    """The forked side: one relay, ready before its command (`pty_relay`)."""

    def __init__(self, req, parent, ctl, taken, library):
        self.req, self.parent, self.ctl, self.taken = req, parent, ctl, taken
        self.library = library
        self.command_id = None

    def hold(self, opts):
        buf = b""
        while b"\n" not in buf:
            # `parent` reads as closed when the process that forked this died.
            if self.parent in select.select([self.req, self.parent], [], [])[0]:
                # Nobody else will take the control directory away, and the
                # shell tells by it that there is nothing here to ask.
                import shutil
                shutil.rmtree(self.ctl, ignore_errors=True)
                return None
            try:
                buf += os.read(self.req, 65536)
            except BlockingIOError:
                continue
        try:
            request = json.loads(buf.split(b"\n", 1)[0].decode("utf-8", "surrogateescape"))
            if request.get("quit"):
                os.write(self.taken, b"q")
                return None
            self.command_id = request["command_id"]
            if self.library and not os.path.exists(self.library):
                return self.refuse()
            opts = normalise({**opts, "command_id": self.command_id, "max_bytes": request["max_bytes"]})
            pagers = {name: request["pagers"][name] for name in PAGER_NAMES if name in request["pagers"]}
        except (ValueError, AttributeError, KeyError, TypeError):
            # Not answered: the shell stops waiting and starts its own.
            os.write(self.taken, b"t")
            return None
        # The scripts hold the operator's values as they were when this process
        # was started; the command gets the ones they have now. A directory a
        # cleaner of $TMPDIR took from under a shell left open is made again,
        # and one of that name that someone else made since is not used.
        directory = opts["dir"]
        try:
            try:
                held = os.lstat(directory)
            except FileNotFoundError:
                os.makedirs(directory, 0o700)
                held = os.lstat(directory)
            import stat
            if not stat.S_ISDIR(held.st_mode) or held.st_uid != os.geteuid():
                return self.refuse()
            if pagers != {name: os.environ[name] for name in PAGER_NAMES if name in os.environ} \
                    or not os.path.exists(os.path.join(directory, "pager-PAGER")):
                for name in PAGER_NAMES:
                    os.environ.pop(name, None)
                os.environ.update(pagers)
                write_pager_wrappers(directory)
        except OSError:
            return self.refuse()
        self.directory = opts["dir"]
        return opts

    def refuse(self):
        """Say at once that the shell has to start its own, rather than leave
        it waiting. It ends this server too, and starts another at its next
        prompt. Nothing is held for the command, so None, as for none."""
        self.reply("-")
        os.write(self.taken, b"q")
        return None

    def reply(self, line):
        fd = os.open(os.path.join(self.ctl, "rep"), os.O_WRONLY | os.O_NONBLOCK)
        try:
            os.write(fd, os.fsencode(line + "\n"))
        finally:
            os.close(fd)

    def answer(self, slave):
        self.reply("%s %d %s %s" % (self.command_id, os.getpid(), slave, self.directory))
        # After the answer: the next relay is made while the command runs.
        os.write(self.taken, b"t")
        for fd in (self.req, self.parent, self.taken):
            os.close(fd)


def warm(argv):
    """Keep one relay ahead of one shell until the shell goes, or says `quit`."""
    import gc
    import shutil
    import signal
    try:
        os.setpgid(0, 0)
    except OSError:
        pass
    os.closerange(4, 4096)
    opts = parse(argv)[0]
    ctl = opts["ctl"]
    owner = int(opts["owner"])
    # The same rule as `pty_relay`'s, asked once for all: stdout and stderr are
    # one terminal. Anything else is served by a relay started on the spot.
    try:
        if not os.isatty(1) or not same_file(1, int(opts["err_fd"])) or "\n" in ctl:
            return 1
        tty = os.ttyname(1)
        os.mkdir(ctl, 0o700)
    except OSError:
        return 1
    # Ended by the shell when an answer did not come: still tidied up below.
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(0))
    # A relay that has ended must not answer `kill -0` as a zombie would.
    signal.signal(signal.SIGCHLD, signal.SIG_IGN)
    waiting = None  # the relay that has no command yet: (pid, its directory)
    made = 0
    try:
        for name in ("req", "rep"):
            os.mkfifo(os.path.join(ctl, name), 0o600)
        req = os.open(os.path.join(ctl, "req"), os.O_RDWR | os.O_NONBLOCK)
        rep = os.open(os.path.join(ctl, "rep"), os.O_RDWR | os.O_NONBLOCK)
        taken_r, taken_w = os.pipe()
        parent_r, parent_w = os.pipe()
        watch = OwnerWatch(owner)
        library = load_for_forks()
        gc.freeze()

        server = os.getpid()

        def relay_ahead():
            directory = "%s.%d" % (ctl[:-len(".ctl")] if ctl.endswith(".ctl") else ctl, made)
            pid = os.fork()
            if pid:
                return pid, directory
            code = 1
            try:
                signal.signal(signal.SIGTERM, signal.SIG_DFL)
                signal.signal(signal.SIGCHLD, signal.SIG_DFL)
                # A group of its own: no signal meant for one relay finds
                # another. Of this process's descriptors, only the terminal
                # and what `WarmRelay` is given.
                os.setpgid(0, 0)
                for fd in [rep, taken_r, parent_w] + ([watch.fd] if watch.fd is not None else []):
                    try:
                        os.close(fd)
                    except OSError:
                        pass  # a kqueue is not inherited
                os.mkdir(directory, 0o700)
                code = pty_relay({**opts, "dir": directory}, WarmRelay(req, parent_r, ctl, taken_w, library))
                # No command, or one whose shell gave up on this relay and
                # started another: nothing else will remove the directory.
                if not os.path.exists(os.path.join(directory, "opened")) \
                        and not os.path.exists(os.path.join(directory, "closed")):
                    shutil.rmtree(directory, ignore_errors=True)
            except BaseException as error:
                trace("warm-relay", repr(error))
            finally:
                # A server that somebody stopped cannot see the shell go. This
                # one does nothing to a server that runs.
                if os.getppid() == server:
                    try:
                        os.kill(server, signal.SIGCONT)
                    except OSError:
                        pass
                # Not `sys.exit`: nothing of the parent's is this process's to
                # unwind, the control directory least of all.
                os._exit(code)

        waiting = relay_ahead()
        write_text(os.path.join(ctl, "tty"), tty + "\n")
        while watch.alive() and os.path.isdir(ctl):
            fds = [taken_r] + ([watch.fd] if watch.fd is not None else [])
            ready = select.select(fds, [], [], watch.poll)[0]
            if watch.fd in ready:
                break  # gone, even where nobody has reaped it yet
            if taken_r not in ready:
                continue
            waiting = None
            if b"q" in os.read(taken_r, 64):
                return 0
            made += 1
            waiting = relay_ahead()
        if select.select([taken_r], [], [], 0)[0]:
            waiting = None  # taken as the shell went: it ends by itself
        return 0
    finally:
        if waiting is not None:
            try:
                os.kill(waiting[0], signal.SIGKILL)
            except OSError:
                pass
            shutil.rmtree(waiting[1], ignore_errors=True)
        for name in ("req", "rep", "tty"):
            try:
                os.unlink(os.path.join(ctl, name))
            except OSError:
                pass
        try:
            os.rmdir(ctl)
        except OSError:
            pass


# What a person reads is not what the terminal was sent. Colour and cursor
# sequences carry nothing a reader of a pentest record wants, and a progress
# bar is one line that was redrawn forty times. The bytes were let through
# untouched on the way to the screen; this is only the stored copy.
ESCAPES = re.compile(
    r"\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)"      # OSC: window titles, hyperlinks
    r"|\x1b\[[0-?]*[ -/]*[@-~]"                 # CSI: colour, cursor, erase
    r"|\x1b[@-Z\\-_]"                           # two-byte escapes
)


def wire_text(value):
    """An argument as text for an event. A working directory that is not UTF-8
    arrives here as lone surrogates, which json.dumps writes as `\\udcff`: JSON,
    but not text. U+FFFD per bad sequence instead, which is what the shell's
    own builders send for the same bytes (shell-common.sh)."""
    return os.fsencode(value).decode("utf-8", "replace")


def clean(text):
    text = ESCAPES.sub("", text).replace("\r\n", "\n")
    if "\r" not in text:
        return text
    # A bare \r returns to the start of the line, so the last thing written
    # after it is what was on screen when the line ended.
    lines = []
    for line in text.split("\n"):
        parts = [p for p in line.split("\r") if p]
        lines.append(parts[-1] if parts else "")
    return "\n".join(lines)


def finish(argv):
    """Build the command_end body from the one part file, on stdout.

    The shell has already restored its descriptors, which is what gives the
    relay its EOF. The relay writes the part whole and renames it into place, so
    a part that is here is complete; one that is missing after the deadline is
    reported as missing rather than as empty.

    There is ONE part, `stdout.json`, holding the merged terminal output (#849).
    The adapters still pass `--stderr-part`; nothing is waited for there, or a
    run would sit in the drain timeout for a file that is never written. The
    row says `stdout_stderr: "merged"` and has no stderr keys.
    """
    opts = normalise(parse(argv)[0])
    sys.stdout.write(json.dumps(finish_event(opts)))
    return 0


def finish_event(opts):
    """`finish`'s body as a dict: the shell's `finish` call prints it, and the
    outbox sender (`sender`) merges it into the command_end it delivers."""
    part = await_part(opts["stdout_part"], float(opts["drain_timeout"])) if opts["stdout_part"] else None

    cut = []
    drained = part is not None
    if part is not None and part.get("truncated"):
        cut.append("stdout:%d" % part.get("cap", 0))

    stdout_bytes = (part or {}).get("bytes", 0)
    background = bool(part and part.get("background"))
    if looks_redirected(opts["command_line"]) and stdout_bytes == 0:
        # `nmap -oN scan.txt` with an empty body and `completeness: complete`
        # reads as a scan that printed nothing, and a reader believes it. The
        # bytes went where the operator sent them; what the record owes is to
        # say so rather than to describe the command as silent (FR-008).
        completeness, disposition = "metadata-only", "redirected"
    elif not drained:
        # Bytes we never got hold of. Saying "complete" here would be the one
        # lie the record cannot afford, and saying nothing would be the other.
        completeness, disposition = "truncated", "captured"
        cut.append("drain-timeout")
    elif background:
        # A background job still holds the terminal. What this row carries is
        # what had been printed when the prompt came back; the rest follows as
        # `command_output` rows with this command_id (`late_output`).
        completeness, disposition = "partial", "captured"
    elif cut:
        completeness, disposition = "truncated", "captured"
    else:
        completeness, disposition = "complete", "captured"

    # A pager the operator's own terminal ran (`pager` mode) leaves this flag
    # beside the part. What it showed never came through here.
    paged = bool(opts["stdout_part"]) and os.path.exists(
        os.path.join(os.path.dirname(opts["stdout_part"]), "paged"))
    if paged and disposition == "captured":
        if stdout_bytes == 0:
            completeness, disposition = "metadata-only", "interactive"
        elif completeness == "complete":
            completeness = "partial"

    event = {
        "exit_code": int_or(opts["exit_code"], 0),
        "duration_sec": int_or(opts["duration_sec"], 0),
        "cwd": wire_text(opts["cwd"]),
        "stdout": clean((part or {}).get("text", "")),
        "stdout_bytes": (part or {}).get("bytes", 0),
        "stdout_truncated": bool((part or {}).get("truncated")),
        "stdout_stderr": "merged",
        "captured_by": opts["captured_by"],
        "command_id": opts["command_id"],
        "completeness": completeness,
        "output_disposition": disposition,
        "limit_hit": ",".join(cut) if cut else None,
    }
    if part and isinstance(part.get("observed_at"), int):
        event["output_started_at"] = part["observed_at"]
    if part and part.get("streamed"):
        event["output_streamed"] = True
        event["completeness"] = "partial"
        event.pop("stdout", None)
    if background:
        event["late_output"] = True
    if opts["source"]:
        event["source"] = opts["source"]
    trace("finish", "exit=%s completeness=%s disposition=%s stdout_bytes=%d drained=%s limit_hit=%s" % (
        event["exit_code"], completeness, disposition, event["stdout_bytes"],
        drained, event["limit_hit"] or "-"))
    return event


def dups_descriptor(rest):
    """What follows `>&`: a descriptor (`2`, `2-`, `-`, `$fd`), or a file name.

    The shell reads `>& word` as a dup only when the word is a number or `-`.
    Anything else is a file, and both streams go there.
    """
    word = rest.lstrip(" \t")
    if not word:
        return True  # nothing to judge; the shell will refuse the line
    if word[0] in "-$":
        return True
    return re.match(r"[0-9]+-?(?=[\s;&|)]|$)", word) is not None


def looks_redirected(line):
    """Did the operator send this command's stdout somewhere other than here?

    This reads the command LINE — what the operator typed — and never the
    command's output, which is the thing FR-002 forbids reading. The
    distinctions that matter:

      `2> err`   stderr only; stdout still comes past the relay
      `>&2`      a descriptor dup, so the bytes still reach a stream we hold
      `>& file`  not a dup: a word that is not a descriptor sends both streams
                 to the file, as `&> file` does
      `&> file`  both, and stdout is gone
      `| tee f`  not a redirection: the pipeline's last stage still writes here

    Over-reporting is the safe direction — it says the record may not have the
    body — so the one case it declines to guess at is the one where some
    stdout did arrive anyway, which the caller checks separately.
    """
    quote = None
    i = 0
    while i < len(line):
        ch = line[i]
        if quote is not None:
            if ch == quote:
                quote = None
            elif ch == "\\" and quote == '"':
                i += 1
        elif ch in ("'", '"'):
            quote = ch
        elif ch == "\\":
            i += 1
        elif ch == ">":
            if i > 0 and line[i - 1] == ">":
                pass  # the second `>` of `>>`, already judged
            elif i > 0 and line[i - 1] == "2" and (i < 2 or not line[i - 2].isalnum()):
                pass  # `2>` / `2>>`: stderr only
            elif line[i + 1:i + 2] == "&" and dups_descriptor(line[i + 2:]):
                pass  # `>&N`: a dup onto a descriptor the relay still holds
            else:
                return True
        i += 1
    return False


def await_part(path, timeout):
    deadline = time.time() + timeout
    while True:
        try:
            with open(path, "r") as fh:
                return json.load(fh)
        except (OSError, ValueError):
            if time.time() > deadline:
                return None
            time.sleep(0.01)


def classify(argv):
    """Which of the three a command is, from the policy beside this file.

    Here rather than in the adapter because the policy must have exactly one
    home: the shell reads it through this, RedLog reads the same file through
    src/core/terminal-class.ts, and a second copy of the names in shell would
    drift silently until the day it put someone's reverse shell through a
    relay (research.md D7).
    """
    # Everything after `--`. Taking argv as given would classify the separator
    # itself, which is in no list and therefore `relayed` — every command,
    # including `nc`.
    opts, command = parse(argv)
    policy = load_policy(terminal_home(opts))
    line = opts["command_line"]
    result = classify_line(line, command, policy, opts["shell"]) if line else None
    if result is None:
        result = classify_argv(command, policy)
    sys.stdout.write(result)
    return 0


# ── Per-terminal state (spec 052 US2) ───────────────────────────────────────
#
# Whether THIS terminal is recording, in what mode, and for which project —
# in a file, because the next prompt is a new `preexec` in a shell that has
# kept no memory of the last one, a subshell loses every variable, and RedLog
# has to be able to read the same answer for the capture card. One file, two
# readers, no way for the terminal and the card to disagree (FR-022, FR-023,
# contracts/shell-commands.md rule 2).
#
# The transitions are mirrored from `src/core/terminal-enrollment.ts`: the
# shell cannot call TypeScript and RedLog will not spawn python3 to draw a
# settings panel, so there are two implementations of rules that must agree.
# `test/terminal-enrollment-agreement.test.ts` runs both over the same
# sequences — the same arrangement that caught `classify` reading its own `--`.


def terminal_home(opts):
    return opts["home"] or os.path.expanduser("~")


def terminal_state_path(opts):
    home = terminal_home(opts)
    session = re.sub(r"[^A-Za-z0-9._-]", "_", opts["session"] or "unknown")
    return os.path.join(home, ".redlog", "terminals", session + ".json")


def machine_mode_path(opts):
    return os.path.join(terminal_home(opts), ".redlog", "terminal-mode")


def read_machine_mode(opts):
    """`auto` unless the operator said otherwise. D4: the installed default is
    auto, because a feature whose point is that there is nothing to type is not
    one you opt each terminal into."""
    try:
        with open(machine_mode_path(opts), "r") as fh:
            value = fh.read().strip()
    except OSError:
        return "auto"
    return "manual" if value == "manual" else "auto"


def read_identity(opts):
    """Pinned when the terminal opens, never updated (FR-010). The same file
    `shell-common.sh` embeds in a spooled event."""
    path = os.path.join(terminal_home(opts), ".redlog", "active-identity.json")
    try:
        with open(path, "r") as fh:
            ident = json.load(fh)
    except (OSError, ValueError):
        return "", ""
    return str(ident.get("engagementId", "")), str(ident.get("operatorId", ""))


def read_terminal_state(opts):
    try:
        with open(terminal_state_path(opts), "r") as fh:
            value = json.load(fh)
    except (OSError, ValueError):
        return None
    return value if isinstance(value, dict) and value.get("sessionId") else None


def apply_terminal_action(state, action, opts):
    """Every transition in one place, because the rules only hold together.

    A terminal whose project moved out from under it stays stopped, whatever
    it is asked: letting `redlog start` or `redlog mode auto` undo that would
    make FR-010's pin one keystroke deep, and the failure it prevents is a
    command from engagement A filed under B — a lie in a document a client
    reads.
    """
    pin_broken = state.get("stoppedReason") == "project-switched"
    out = dict(state)
    if action == "stop":
        out["recording"] = False
        out["stoppedReason"] = opts["reason"] or "operator"
    elif action == "start":
        if not pin_broken:
            out["recording"] = True
            out.pop("stoppedReason", None)
    elif action == "mode":
        mode = "manual" if opts["mode"] == "manual" else "auto"
        out["mode"] = mode
        if not pin_broken:
            if mode == "auto":
                out["recording"] = True
                out.pop("stoppedReason", None)
            else:
                out["recording"] = False
                out["stoppedReason"] = "operator"
    elif action == "project":
        # No `--engagement` means "whatever RedLog has open now", which is the
        # question the adapter is actually asking at each prompt. Defaulting to
        # the empty string instead would read as a switch every time.
        current = opts["engagement"] or read_identity(opts)[0]
        if current != state.get("engagementId"):
            out["recording"] = False
            out["stoppedReason"] = "project-switched"
    return out


def begin_terminal(opts):
    mode = opts["mode"] or read_machine_mode(opts)
    engagement, operator = read_identity(opts)
    return {
        "sessionId": opts["session"] or "unknown",
        "mode": "manual" if mode == "manual" else "auto",
        "recording": mode != "manual",
        "engagementId": opts["engagement"] or engagement,
        "operatorId": opts["operator"] or operator,
        "startedAt": int(time.time() * 1000),
    }


def adopt_terminal(state, opts):
    """`begin` for a terminal that loaded with no project open, now that one is.

    `begin` keeps an existing state, so it cannot pin one written while no
    project was open, and that terminal said "not recording" in `redlog status`
    while its events were being sent, with no pin for a later switch to break.
    This fills the pin the first time a project is seen and changes nothing
    else: a `redlog stop` given before the project opened still stands. A
    terminal already pinned is never re-pinned; that is FR-010's switch.
    """
    if state is None:
        return begin_terminal(opts)
    if state.get("engagementId") or state.get("stoppedReason") == "project-switched":
        return state
    engagement, operator = read_identity(opts)
    if not engagement:
        return state
    out = dict(state)
    out["engagementId"] = engagement
    out["operatorId"] = operator
    return out


def human_state(state):
    if state is None:
        return "not enrolled · no state for this terminal"
    recording = state.get("recording") is True
    head = "recording enabled" if recording else "stopped"
    if recording and not state.get("engagementId"):
        head = "not recording (no project; open a project and a new terminal)"
    elif recording and not state.get("operatorId"):
        head = "not recording (missing operator identity; open a project and a new terminal)"
    if not recording and state.get("stoppedReason"):
        head += " (%s)" % state["stoppedReason"]
    return "%s · mode %s · project %s · terminal %s" % (
        head, state.get("mode", "auto"),
        state.get("engagementId") or "(none)", state.get("sessionId", ""))


def state_cmd(argv):
    opts = parse(argv)[0]
    action = opts["action"]

    if action == "begin":
        state = read_terminal_state(opts) or begin_terminal(opts)
    elif action == "adopt":
        state = adopt_terminal(read_terminal_state(opts), opts)
    elif action in (None, "show"):
        state = read_terminal_state(opts)
    else:
        current = read_terminal_state(opts) or begin_terminal(opts)
        state = apply_terminal_action(current, action, opts)
        if action == "mode":
            # Machine-level, per contracts/shell-commands.md: `redlog mode`
            # switches what a NEW terminal starts as, and applies to this one
            # as well, because an operator who types it means now.
            # With the newline: an operator who `cat`s or edits this should
            # find a normal text file, not one their shell marks as truncated.
            write_text(machine_mode_path(opts), state["mode"] + "\n")

    if action not in (None, "show"):
        write_json(terminal_state_path(opts), state)

    if opts["format"] == "human":
        sys.stdout.write(human_state(state))
    else:
        sys.stdout.write(json.dumps(state) if state is not None else "{}")
    return 0


def boot_cmd(argv):
    """`state --action begin`, then `policy --field pty`: what the zsh adapter
    asks as it loads, in one python3 instead of two — every new tab waited for
    both. Each half is what its own mode does, and the first failing does not
    stop the second, as two separate calls would not have. Only the second
    half prints. An adapter that meets a relay without this mode (2, from
    `main`) asks the two questions separately.
    """
    opts = parse(argv)[0]
    common = []
    for flag, key in (("--home", "home"), ("--session", "session")):
        if opts[key] is not None:
            common += [flag, opts[key]]
    out = sys.stdout
    try:
        sys.stdout = open(os.devnull, "w")
        state_cmd(common + ["--action", "begin"])
    except (Exception, SystemExit):
        pass
    finally:
        if sys.stdout is not out:
            sys.stdout.close()
        sys.stdout = out
    home = ["--home", opts["home"]] if opts["home"] is not None else []
    return policy_field(home + ["--field", "pty"])


def write_text(path, text):
    try:
        os.makedirs(os.path.dirname(path), exist_ok=True)
        tmp = path + ".part"
        with open(tmp, "w") as fh:
            fh.write(text)
        os.replace(tmp, path)
    except OSError:
        pass


CLASS_FIELDS = ("relayed", "pty", "native")


def policy_field(argv):
    """The class policy: read one list, or move a command between classes.

    The adapter installs a wrapper per `pty` program at startup and needs the
    list to do it; `redlog class` edits it. Both go through here rather than
    carrying their own copy, for the same reason the classifier does: one home
    for the names (research.md D7).

    Edits land in an overlay under `~/.redlog/`, never in the shipped
    `hooks/command-class.json` — an install must be able to replace that file
    without taking the operator's choices with it.
    """
    opts = parse(argv)[0]
    action = opts["action"] or ("field" if opts["field"] else "list")

    if action == "field":
        values = load_policy(terminal_home(opts)).get(opts["field"])
        if not isinstance(values, list):
            return 2
        sys.stdout.write("\n".join(str(v) for v in values))
        return 0

    if action == "list":
        shipped = read_shipped()
        contributed = read_contributed_file(terminal_home(opts))
        policy = build_policy(shipped, read_overlay_file(terminal_home(opts)), contributed)
        for name in ("native", "pty"):
            sys.stdout.write("%s: %s\n" % (name, " ".join(policy.get(name, []))))
        # `relayed` is not a list — it is what a command is when it is in no
        # other one. Printing a list of "everything else" would be a lie the
        # moment the operator ran something new.
        sys.stdout.write("relayed: everything else\n")
        for line in policy_notes(shipped.get("terminalProfiles", []), normalize_contributed(contributed)[0], policy):
            sys.stdout.write(line + "\n")
        return 0

    given = opts["command"] or ""
    if not given or action not in ("add", "remove"):
        return 2
    command = basename(given)
    target = opts["field"]
    if action == "add" and target not in CLASS_FIELDS:
        return 2
    # Not a name the wrapper can be built from: refused before anything is
    # written, with its own status so the hook can say so (2 is "no such class").
    # `foo/` is one: nothing is left of it once the directory is taken off.
    if (action == "add" and not EXECUTABLE.fullmatch(command)) or (action == "remove" and not command):
        sys.stderr.write("redlog-relay: %r is not a bare command name\n" % given)
        return 3
    # Read through the same normalization the compiler uses, so a hand-edited
    # field that is not a list is rewritten here instead of crashing the edit.
    # A file that cannot be read at all is not an empty overlay: the edit
    # rewrites the whole file, so it would replace what the operator wrote with
    # one line of what they just did. It is left as it is (4).
    path = overlay_path(opts)
    try:
        raw = read_json_capped(path)
    except FileNotFoundError:
        raw = None
    except (OSError, ValueError) as exc:
        sys.stderr.write("redlog-relay: %s cannot be read (%s); it was not changed. "
                         "Fix or delete it, then run this again.\n" % (path, exc))
        return 4
    overlay = dict(raw) if isinstance(raw, dict) else {}
    overlay.update(normalize_overlay(raw)[0])

    # `remove` undoes the operator's own edit and nothing else, so the command
    # is back where the shipped defaults put it. Taking a command out of its
    # default class is `add relayed`, which has to be recorded too: relayed is
    # not a list in the defaults, but an override to it must be (#296).
    if action == "remove":
        for name in CLASS_FIELDS:
            overlay.setdefault(name, [])
            overlay[name] = [c for c in overlay[name] if c != command]
    elif action == "add":
        for name in CLASS_FIELDS:
            overlay.setdefault(name, [])
            overlay[name] = [c for c in overlay[name] if c != command]
        overlay[target].append(command)
    overlay.pop("removed", None)

    write_json(overlay_path(opts), overlay)
    return 0


def overlay_path(opts):
    return os.path.join(terminal_home(opts), ".redlog", "command-class.json")


# The most either file under ~/.redlog that the policy reads may hold. Both are
# written by RedLog and are a few KB; anything bigger was not written by it, and
# is read as not readable instead of being parsed. Mirrored by
# CLASS_FILE_MAX_BYTES in src/core/terminal-class.ts.
MAX_CLASS_FILE_BYTES = 1024 * 1024

# How deep either file may nest. RedLog's own are four levels deep. Python's
# parser gives up near a thousand levels with RecursionError and V8 parses any
# depth, so an explicit cap is what makes "too deep" one answer on both sides.
# Mirrored by CLASS_FILE_MAX_DEPTH in src/core/terminal-class.ts.
MAX_CLASS_JSON_DEPTH = 32


def nests_deeper_than(value, limit=MAX_CLASS_JSON_DEPTH):
    """Whether a parsed value nests deeper than `limit` containers. Iterative."""
    stack = [(value, 1)]
    while stack:
        node, depth = stack.pop()
        if isinstance(node, dict):
            children = node.values()
        elif isinstance(node, list):
            children = node
        else:
            continue
        if depth > limit:
            return True
        stack.extend((child, depth + 1) for child in children)
    return False


def refuse_constant(name):
    raise ValueError("not JSON: %s" % name)


def read_json_capped(path):
    """JSON from a file the policy reads, or ValueError when it cannot be used.

    FileNotFoundError and other OSErrors pass through. A file over the cap is
    not read past it, and a file nested so deep that json recurses out of stack
    (RecursionError, which is not a ValueError) is the same refusal: a hand-edit
    must not be able to stop `classify` and `--field pty` with a traceback,
    which leaves zsh without PTY wrappers and every command native, silently.

    Three more things JSON.parse in the app refuses, and so must this: NaN and
    Infinity, which Python's parser takes unless told not to; a byte that is not
    UTF-8, which the strict decode refuses (the app decodes the same way); and a
    byte order mark, which is not JSON in either.
    """
    with open(path, "rb") as fh:
        data = fh.read(MAX_CLASS_FILE_BYTES + 1)
    if len(data) > MAX_CLASS_FILE_BYTES:
        raise ValueError("file is larger than %d bytes" % MAX_CLASS_FILE_BYTES)
    try:
        parsed = json.loads(data.decode("utf-8"), parse_constant=refuse_constant)
    except RecursionError:
        raise ValueError("nested too deeply")
    if nests_deeper_than(parsed):
        raise ValueError("nested too deeply")
    return parsed


def read_overlay_file(home):
    """The operator's overlay exactly as parsed, or None when there is none.

    Not coerced to a dict: whether it is usable is normalize_overlay's call,
    so that a file that is not an object and a file that is both get one rule.
    """
    try:
        return read_json_capped(overlay_path({"home": home}))
    except (OSError, ValueError):
        return None


def classify_argv(command, policy):
    i = walk_wrappers(command, policy)
    program = basename(command[i] if i < len(command) else "")
    if program == "":
        # Not a command. `native` and not `relayed`, so a bare Enter does not
        # route the prompt itself through a relay.
        return "native"
    if program in policy["pty"]:
        return "pty"
    if program in policy["native"]:
        return "native"
    if program in policy["repl"]:
        rest = command[i + 1:]
        given = any(a in policy["replScriptFlags"] or not a.startswith("-") for a in rest)
        return "relayed" if given else "native"
    return "relayed"


SHELLS = {"bash", "sh", "zsh"}
STAGE_PREFIXES = {"if", "then", "elif", "else", "do", "while", "until", "!", "{", "("}


def stage_command(words):
    start = 0
    while start < len(words) and (words[start] in STAGE_PREFIXES or ASSIGNMENT.match(words[start])):
        start += 1
    return words[start:]


# Match quoted and escaped words whole before looking at redirections. A
# numeric fd is special only at the start of a token (`file2<in` uses fd 0).
SHELL_WORD = r"""(?:'[^']*'|"(?:\\.|[^"\\])*"|\\.|[^\s<>'"\\])+"""
SHELL_REDIRECT = re.compile(
    r"(?P<fd>[0-9]*)(?P<op><<<|<<-?|<&|<>|<|>>|>&|>)\s*" + SHELL_WORD
    + "|" + SHELL_WORD
)


def interactive_shell(stage, words, policy):
    """A local shell expecting terminal input needs the original descriptors."""
    if "<" in stage or ">" in stage:
        words = []
        for token in SHELL_REDIRECT.finditer(stage):
            fd, op = token.group("fd", "op")
            if op is None:
                words.extend(shlex.split(token[0]))
            elif fd == "0" or (fd == "" and op.startswith("<")):
                return False
        words = stage_command(words)
    if words[:1] == ["exec"]:
        # Only the classification. An exec still replaces the parent shell.
        words = words[1:]
    i = walk_wrappers(words, policy)
    if i >= len(words):
        return False  # bare wrappers such as sudo -s already classify as native
    program = basename(words[i])
    if program not in SHELLS and program != "su":
        return False
    if any(entry["command"] == program and entry["source"] == "override"
           and entry["mode"] == "relayed" for entry in policy["entries"]):
        return False
    args = words[i + 1:]
    if program == "su":
        return not any(arg == "--command" or arg.startswith("--command=") or
                       (arg.startswith("-") and not arg.startswith("--") and "c" in arg[1:])
                       for arg in args)
    # A shell flag can consume an operand without that operand being a script.
    # -s (read stdin) also permits positional arguments.
    read_stdin = False
    options = iter(args)
    for arg in options:
        if arg in ("--", "-"):
            return read_stdin or next(options, None) is None
        if arg in ("--rcfile", "--init-file", "--emulate", "-o", "+o", "-O", "+O"):
            next(options, None)
        elif arg.startswith("--"):
            continue
        elif arg.startswith("-"):
            if "c" in arg[1:]:
                return False
            read_stdin = read_stdin or "s" in arg[1:]
        elif not arg.startswith("+"):
            return read_stdin
    return True


EXEC_LOGIN_SHELL = re.compile(r'^(exec[ \t]+)(\$SHELL|"\$SHELL")(?=\s|$)')


# `exec` followed by redirections and nothing else. A numbered descriptor, or
# zsh's `{name}` form, may lead each one.
EXEC_REDIRECTS_ONLY = re.compile(
    r"^\s*exec(?:\s+(?:[0-9]+|\{[A-Za-z_][A-Za-z0-9_]*\})?(?:<<<|<<-?|<&|<>|<|>>|>&|>\||>)\s*" + SHELL_WORD + r")+\s*$"
)


def classify_line(line, command, policy, login_shell=None):
    """The shapes the relay has to decline, decided from the whole line.

    FR-029. The relay holds the shell's descriptors for the duration of the
    command, so what matters is not only what the first word is:

      `cat log | less`   classified on `cat` this is relayed, and then the
                         pager's stdout is a pipe instead of a terminal — it
                         stops being a pager. A native or pty stage anywhere
                         on a relayed line stands it down.
      `cd /tmp; less f` the same rule applies across a compound line: the
                         relay would hold the descriptors for both commands.
      `nmap | tee f`     is NOT a hazard and is worth capturing: the last
                         stage still writes to the terminal, which is exactly
                         what the relay is holding.
      `nmap -oN f > out` the operator has already pointed stdout somewhere
                         else, so there is nothing for the relay to hold.
                         Standing down saves starting two processes to watch
                         an empty descriptor; the record says `redirected`
                         either way (FR-008).

    Returns None when the line says nothing special and the argv path decides.
    """
    if looks_redirected(line):
        return "redirected"
    commands = split_command_line(line)
    # `exec 2>>log`, `exec 3<&0`: an `exec` with no command re-points the
    # shell's OWN descriptors, for good. Relayed, the adapter saved the old
    # ones before the line and put them back after it, so the operator's
    # redirection was undone at the next prompt and said nothing: stderr sent
    # to a log kept arriving on the screen. Nothing is held across such a line.
    if any(EXEC_REDIRECTS_ONLY.match(stage) for stages in commands for stage in stages):
        return "native"
    has_pipeline = any(len(stages) > 1 for stages in commands)
    if len(commands) == 1 and not has_pipeline:
        stage = commands[0][0]
        # Only this known parameter is resolved. Do not expand arbitrary
        # shell words or expand a single-quoted, literal $SHELL.
        match = EXEC_LOGIN_SHELL.match(stage)
        if match and login_shell and (
            match[2].startswith('"') or not any(ch.isspace() for ch in login_shell)
        ):
            stage = match[1] + shlex.quote(login_shell) + stage[match.end():]
        try:
            if interactive_shell(stage, stage_command(shlex.split(stage)), policy):
                return "native" if classify_argv(command, policy) == "relayed" else None
        except ValueError:
            pass
        return None
    # Pipelines already decide before the argv path. For other compound lines,
    # preserve a first command's native or pty answer from argv.
    if not has_pipeline and classify_argv(command, policy) != "relayed":
        return None
    for stages in commands:
        for i, stage in enumerate(stages):
            try:
                words = stage_command(shlex.split(stage))
            except ValueError:
                # Unbalanced quotes: the safe answer is to hold nothing.
                return "native"
            if words and classify_argv(words, policy) in ("native", "pty"):
                return "native"
            if i == 0 and interactive_shell(stage, words, policy):
                return "native"
    return "relayed" if has_pipeline else None


def split_command_line(line):
    """Split a line into simple commands, grouped into pipeline stages."""
    commands = []
    stages = []
    start = 0
    quote = None
    i = 0
    # Keep the scan flat inside $(...) and backticks. A separator there can
    # make us stand down unnecessarily, which is safer than wedging a prompt.
    while i < len(line):
        ch = line[i]
        if quote is not None:
            if ch == quote:
                quote = None
            elif ch == "\\" and quote == '"':
                i += 1
        elif ch in ("'", '"'):
            quote = ch
        elif ch == "\\":
            i += 1
        elif line[i:i + 2] in (">&", "<&", "&>"):
            i += 1
        elif ch in "|;&\n":
            pair = line[i:i + 2]
            stage = line[start:i].strip()
            if stage:
                stages.append(stage)
            # A newline immediately after a pipe continues that pipeline.
            if (ch != "|" or pair == "||") and (ch != "\n" or stage):
                if stages:
                    commands.append(stages)
                    stages = []
            if pair in ("||", "&&", "|&"):
                i += 1
            start = i + 1
        i += 1
    stage = line[start:].strip()
    if stage:
        stages.append(stage)
    if stages:
        commands.append(stages)
    return commands


def walk_wrappers(argv, policy):
    operands = policy.get("wrapperOperands", {})
    i = 0
    while i < len(argv):
        name = basename(argv[i])
        wrapper = policy["wrappers"].get(name)
        if wrapper is None:
            break
        i += 1
        while i < len(argv):
            token = argv[i]
            if token == "--":
                i += 1
                break
            if token.startswith("-"):
                i += 2 if token in wrapper else 1
                continue
            if ASSIGNMENT.match(token):
                i += 1
                continue
            break
        # `timeout 30 nc`: the duration is the wrapper's, not the command.
        i += operands.get(name, 0)
    return i


def read_shipped():
    path = os.path.join(os.path.dirname(os.path.abspath(__file__)), "command-class.json")
    with open(path, "r") as fh:
        return json.load(fh)


def contributed_path(opts):
    return os.path.join(terminal_home(opts), ".redlog", "terminal-profiles.json")


def read_contributed_file(home):
    """The plugins' snapshot exactly as parsed: None when there is no file,
    False when it cannot be read or parsed, else what it parsed to.

    Not coerced: whether it is usable is normalize_contributed's call. What
    cannot be read is decided in read_json_capped, the same for the overlay.
    """
    try:
        return read_json_capped(contributed_path({"home": home}))
    except FileNotFoundError:
        return None
    except (OSError, ValueError):
        return False


def load_policy(home=None):
    """The shipped policy compiled with the operator's overlay on top, and the
    plugins' snapshot beside it.

    The overlay and the snapshot live under `~/.redlog/` and the defaults ship
    beside this file, so an install can replace `hooks/command-class.json`
    without taking the operator's choices with it, and `redlog class` never
    edits a file the next install will overwrite. `home=None` compiles with
    neither.
    """
    if home is None:
        return build_policy(read_shipped(), None)
    return build_policy(read_shipped(), read_overlay_file(home), read_contributed_file(home))


def build_policy(shipped, overlay, contributed=None):
    """What classify_argv reads. Never the raw file: the shipped native and
    pty lists no longer hold every default, because tool profiles name the
    rest, and only compile_policy puts them together."""
    policy = {
        "repl": shipped.get("repl", []),
        "replScriptFlags": shipped.get("replScriptFlags", []),
        "wrappers": shipped.get("wrappers", {}),
        "wrapperOperands": shipped.get("wrapperOperands", {}),
    }
    policy.update(compile_policy(overlay, shipped, contributed))
    return policy


MODES = ("native", "pty", "relayed")


def normalize_overlay(raw):
    """The operator's overlay as {relayed, pty, native: [str]} plus problems.

    Whatever else the file holds is ignored, the retired `removed` key
    included. A field that is not a list is ignored whole, a non-string item
    is dropped, and either one is recorded once for its field, in the order
    native, pty, relayed. Mirrored by normalizeOverlay in
    src/core/terminal-class.ts.
    """
    lists = {name: [] for name in CLASS_FIELDS}
    problems = []
    if not isinstance(raw, dict):
        return lists, problems
    for name in MODES:
        if name not in raw:
            continue
        value = raw[name]
        if not isinstance(value, list):
            problems.append({"kind": "invalid-overlay", "field": name})
            continue
        # A bare command name only, as an executable of a profile is: the zsh
        # adapter pastes `--field pty` into the source of a wrapper function.
        kept = [c for c in value if isinstance(c, str) and EXECUTABLE.fullmatch(c)]
        if len(kept) != len(value):
            problems.append({"kind": "invalid-overlay-names", "field": name})
        lists[name] = kept
    return lists, problems


def compile_policy(overlay, shipped, contributed=None):
    """Layer the policy: defaults, then tool profiles, then the operator's overlay.

    Returns {native, pty, entries, problems}. The highest layer that names a
    command decides its mode; a command no layer names is relayed. Two
    profiles that claim one executable in different modes cancel out, so the
    layer below keeps it and the clash is a problem for the operator to
    settle.

    `contributed` is the plugins' snapshot, as read_contributed_file returns it
    (`~/.redlog/terminal-profiles.json`): its profiles join the profile layer
    after the shipped ones, and its `held` map is the one thing that changes
    the rule above. When profiles disagree on a command and one is the
    recorded holder, the holder keeps it and the clash is still reported, with
    `kept` naming it. With no snapshot nothing holds anything and this is the
    layering above. Pure over its three arguments. Mirrored by
    compileClassPolicy in src/core/terminal-class.ts, and
    test/command-class.test.ts runs both over the same cases, including list
    order.
    """
    layer = {}  # command -> (mode, source, profile id); insertion order is list order
    for command in shipped.get("native", []):
        layer[command] = ("native", "default", None)
    # After native, so a command in both lists is pty, as classify has it.
    for command in shipped.get("pty", []):
        layer[command] = ("pty", "default", None)

    snapshot_profiles, held, problems = normalize_contributed(contributed)
    claims = {}  # command -> [{profile, mode}], first claimant first
    # The plugins' profiles join after the shipped ones, so `#<index>` keeps counting.
    for index, profile in enumerate(list(shipped.get("terminalProfiles", [])) + snapshot_profiles):
        if not valid_profile(profile):
            # Named by its id only when that is safe to print: it comes out of a file.
            ident = profile["id"] if isinstance(profile, dict) and valid_id(profile.get("id")) else "#%d" % index
            problems.append({"kind": "invalid-profile", "profile": ident})
            continue
        for command in profile["executables"]:
            claimed = claims.setdefault(command, [])
            if not any(c["profile"] == profile["id"] for c in claimed):
                claimed.append({"profile": profile["id"], "mode": profile["mode"]})
    conflicts = []
    for command, claimed in claims.items():
        # The profile that had this command when the snapshot was written, if
        # it still claims it. With no snapshot nothing holds anything.
        holding = next((c for c in claimed if c["profile"] == held.get(command)), None)
        if len({c["mode"] for c in claimed}) == 1:
            winner = holding or claimed[0]
            layer[command] = (winner["mode"], "profile", winner["profile"])
        elif holding is not None:
            # Disagreement over a command somebody already has: the holder
            # keeps it, and the clash is still reported.
            layer[command] = (holding["mode"], "profile", holding["profile"])
            conflicts.append({"kind": "conflict", "command": command, "claims": claimed, "kept": holding["profile"]})
        else:
            conflicts.append({"kind": "conflict", "command": command, "claims": claimed})
    problems += sorted(conflicts, key=lambda p: p["command"])

    overlay_lists, overlay_problems = normalize_overlay(overlay)
    problems += overlay_problems
    # Ascending, so a hand-edit naming one command twice resolves
    # pty over native over relayed.
    for mode in ("relayed", "native", "pty"):
        for command in overlay_lists[mode]:
            layer[command] = (mode, "override", None)

    entries = []
    for command in sorted(set(layer) | {p["command"] for p in problems if p["kind"] == "conflict"}):
        mode, source, profile = layer.get(command, ("relayed", "fallback", None))
        entry = {"command": command, "mode": mode, "source": source}
        if source == "profile":
            entry["profile"] = profile
        entries.append(entry)
    return {
        "native": [c for c, v in layer.items() if v[0] == "native"],
        "pty": [c for c, v in layer.items() if v[0] == "pty"],
        "entries": entries,
        "problems": problems,
    }


# A bare command name. A security bound, not tidiness: the adapter pastes each
# `pty` executable into the source of a wrapper function, so a name with a `;`,
# a space or a newline in it would be shell code. `fullmatch`, because `$`
# matches before a trailing newline here and `x\n` has to fail. Mirrored by
# EXECUTABLE in src/core/terminal-class.ts.
EXECUTABLE = re.compile(r"[A-Za-z0-9_][A-Za-z0-9._+-]{0,63}")


# A profile id: lowercase words, optionally `<plugin>/<id>`, at most 129
# characters. An id is printed by `redlog class list`, so what is not this shape
# is never shown, only counted by position. Mirrored by PROFILE_ID in
# src/core/terminal-class.ts. fullmatch, not `$`: Python's `$` also matches
# before a trailing newline.
PROFILE_ID = re.compile(r"[a-z0-9][a-z0-9-]*(/[a-z0-9][a-z0-9-]*)?")
PROFILE_ID_MAX = 129


def valid_id(ident):
    return isinstance(ident, str) and len(ident) <= PROFILE_ID_MAX and PROFILE_ID.fullmatch(ident) is not None


def valid_profile(profile):
    return (
        isinstance(profile, dict)
        and valid_id(profile.get("id"))
        and profile.get("mode") in MODES
        and isinstance(profile.get("executables"), list)
        and len(profile["executables"]) > 0
        and all(isinstance(c, str) and EXECUTABLE.fullmatch(c) for c in profile["executables"])
    )


def normalize_contributed(raw):
    """The plugins' snapshot as (profiles, held, problems).

    None is no file (and a file that says `null`): nothing, silently. Anything
    that is not a version-1 object with a list of profiles and an object of
    held is no snapshot at all, and one problem says why; a version above 1 is
    a file a newer RedLog wrote. A `held` value that is not a string is
    dropped, and each profile is passed through for valid_profile to judge.
    Mirrored by normalizeContributed in src/core/terminal-class.ts.
    """
    if raw is None:
        return [], {}, []
    unreadable = ([], {}, [{"kind": "invalid-snapshot", "reason": "unreadable"}])
    if not isinstance(raw, dict):
        return unreadable
    version = raw.get("version")
    number = not isinstance(version, bool) and isinstance(version, (int, float))
    if number and version > 1:
        return [], {}, [{"kind": "invalid-snapshot", "reason": "unsupported-version"}]
    if not number or version != 1:
        return unreadable
    if not isinstance(raw.get("profiles"), list) or not isinstance(raw.get("held"), dict):
        return unreadable
    held = {c: p for c, p in raw["held"].items() if isinstance(p, str)}
    return list(raw["profiles"]), held, []


def display_name(profile):
    """What a profile is called in a listing: its name when that is one plain
    line with no colon (a colon is how `native:` and `pty:` look like headers),
    else its id."""
    name = profile.get("name")
    if isinstance(name, str) and name and ":" not in name and plain_line(name):
        return name
    return profile["id"]


def plain_line(text):
    """True when text can be printed as one line: it encodes as UTF-8 (a lone
    surrogate does not, and writing one to stdout raises), and holds no C0, DEL
    or C1 control and no Unicode line or paragraph separator. The same rule as
    NOT_A_PLAIN_LINE in src/core/terminal-profiles.ts, which refuses such a name
    at registration; this covers a snapshot edited by hand."""
    try:
        text.encode("utf-8")
    except UnicodeEncodeError:
        return False
    return not any(ord(ch) < 0x20 or 0x7F <= ord(ch) <= 0x9F or ch in "\u2028\u2029" for ch in text)


def policy_notes(bundled, contributed, policy):
    """The lines `redlog class list` prints after the three class lines.

    `bundled` and `contributed` are the profiles of the shipped file and of the
    plugins' snapshot, as parsed. None of the lines may contain `native:`,
    `pty:` or `relayed:`: the tests, and anyone grepping the listing, take
    those as the headers.
    """
    entries = {e["command"]: e for e in policy["entries"]}

    def usable(profiles):
        return [p for p in profiles if isinstance(p, dict) and isinstance(p.get("id"), str)]

    bundled = usable(bundled)
    contributed = usable(contributed)
    names = {}
    for p in bundled + contributed:
        names.setdefault(p["id"], display_name(p))
    # A plugin's profile is named with the plugin it came from, which is its
    # id's prefix. A bundled one is just its name.
    plugins = {}
    for p in contributed:
        if p["id"] not in {b["id"] for b in bundled}:
            plugins.setdefault(p["id"], p["id"].split("/", 1)[0] if "/" in p["id"] else None)

    def label(ident):
        origin = plugins.get(ident)
        return names.get(ident, ident) if origin is None else "%s from %s" % (names[ident], origin)

    def owned_by(p):
        listed = [c for c in (p.get("executables") if isinstance(p.get("executables"), list) else []) if isinstance(c, str)]
        return [c for c in dict.fromkeys(listed)
                if c in entries and entries[c]["source"] == "profile" and entries[c].get("profile") == p["id"]]

    lines = []
    for heading, group in (("tool profiles", bundled), ("plugin profiles", contributed)):
        shown = []
        for p in group:
            owned = owned_by(p)
            if owned:
                shown.append("%s (%s)" % (label(p["id"]), " ".join(owned)))
        if shown:
            lines.append("%s: %s" % (heading, ", ".join(shown)))
    changes = ["%s (%s)" % (e["command"], e["mode"]) for e in policy["entries"] if e["source"] == "override"]
    if changes:
        lines.append("your changes: " + ", ".join(changes))

    def joined(said):
        return said[0] if len(said) == 1 else ", ".join(said[:-1]) + " and " + said[-1]

    for problem in policy["problems"]:
        if problem["kind"] != "conflict" or entries[problem["command"]]["source"] == "override":
            continue
        command = problem["command"]
        kept = problem.get("kept")
        if kept is None:
            said = ["%s (%s)" % (label(c["profile"]), c["mode"]) for c in problem["claims"]]
            lines.append("%s stays %s because profiles %s disagree; choose one with: redlog class add <class> %s"
                         % (command, entries[command]["mode"], joined(said), command))
        else:
            others = ["%s (%s)" % (label(c["profile"]), c["mode"]) for c in problem["claims"] if c["profile"] != kept]
            # No "from" here: label() already says it for a plugin's profile.
            # And no colon after the class, which is how a header looks.
            lines.append("%s stays %s because %s had it first; %s %s not applied; choose one with: redlog class add <class> %s"
                         % (command, entries[command]["mode"], label(kept), joined(others),
                            "is" if len(others) == 1 else "are", command))
    for problem in policy["problems"]:
        # The two are different faults, and the operator fixes them differently:
        # a field that is no list is ignored whole; in a list, only the entries
        # that are not command names are.
        if problem["kind"] == "invalid-overlay":
            lines.append("ignored in ~/.redlog/command-class.json: %s is not a list of commands" % problem["field"])
        elif problem["kind"] == "invalid-overlay-names":
            lines.append("ignored in ~/.redlog/command-class.json: %s lists something that is not a command name"
                         % problem["field"])
    for problem in policy["problems"]:
        if problem["kind"] == "invalid-snapshot":
            why = "written by a newer RedLog" if problem["reason"] == "unsupported-version" else "not readable"
            lines.append("ignored ~/.redlog/terminal-profiles.json: %s, so no plugin profile applies" % why)
    for problem in policy["problems"]:
        if problem["kind"] == "invalid-profile":
            lines.append("skipped tool profile %s: not valid" % problem["profile"])
    return lines


def basename(token):
    return token.rsplit("/", 1)[-1]


def int_or(value, fallback):
    try:
        return int(value)
    except (TypeError, ValueError):
        return fallback


# ── Tool detection (#499 PR B) ──────────────────────────────────────────────
#
# Which of the tool profiles' executables this shell can reach. RedLog cannot
# know the PATH a shell's commands resolve against — the rc files that set it
# run after the hook is sourced — so the shell says, once, at its first prompt.
# It is information for a settings panel and nothing else: it is never read by
# `classify`, `policy`, `finish` or `pty`, and a name that is not found changes
# no command's class.

DETECT_MAX_EXECUTABLES = 64
DETECT_DEADLINE_S = 2.0


class DetectDeadline(Exception):
    """The lookup ran out of time. Names it had not reached are unchecked, not missing."""


def profile_executables(profiles):
    """The bare executable names of the profiles `compile_policy` would accept,
    sorted, unique and no more than a report may hold. `profiles` is the shipped
    ones and then the plugins', in the order the compiler reads them (the seam
    `knownProfiles` is in src/core/terminal-class.ts)."""
    names = set()
    for profile in profiles:
        if valid_profile(profile):
            names.update(c for c in profile["executables"] if re.fullmatch(r"[A-Za-z0-9._+-]+", c))
    return sorted(names)[:DETECT_MAX_EXECUTABLES]


def path_dirs(path_value):
    """Absolute PATH entries, in order, once each. A relative entry means
    something different in every process that reads it."""
    seen = set()
    dirs = []
    for entry in path_value.split(os.pathsep):
        if entry and os.path.isabs(entry) and entry not in seen:
            seen.add(entry)
            dirs.append(entry)
    return dirs


def find_executable(name, dirs, windows, pathext, deadline):
    """Where `name` is, or None. POSIX wants a regular file with the execute
    bit; Windows has no such bit, so the bare name and then each PATHEXT
    spelling are tried, as src/core/command-lookup.ts does. `deadline` is a
    time.monotonic() value, checked before every stat."""
    names = [name] + [name + ext for ext in pathext] if windows else [name]
    for directory in dirs:
        for candidate in names:
            if time.monotonic() > deadline:
                raise DetectDeadline()
            path = os.path.join(directory, candidate)
            try:
                if os.path.isfile(path) and (windows or os.access(path, os.X_OK)):
                    return path
            except OSError:
                continue
    return None


def detect_cmd(argv):
    opts = parse(argv)[0]
    started = time.monotonic()
    deadline = started + DETECT_DEADLINE_S
    try:
        shipped = read_shipped()
        contributed = normalize_contributed(read_contributed_file(terminal_home(opts)))[0]
        names = profile_executables(list(shipped.get("terminalProfiles", [])) + list(contributed))
    except (OSError, ValueError):
        return 0
    windows = sys.platform == "win32"
    pathext = [e for e in os.environ.get("PATHEXT", ".COM;.EXE;.BAT;.CMD").split(";") if e]
    dirs = path_dirs(os.environ.get("PATH", ""))
    checked = []
    found = {}
    try:
        for name in names:
            where = find_executable(name, dirs, windows, pathext, deadline)
            checked.append(name)
            if where:
                found[name] = where
    except DetectDeadline:
        pass
    shell = opts["shell"] if opts["shell"] and re.fullmatch(r"[A-Za-z0-9._-]{1,32}", opts["shell"]) else "unknown"
    distro = (os.environ.get("WSL_DISTRO_NAME") or "")[:128]
    # The id is what RedLog reads back and matches against `^shell:[A-Za-z0-9._:-]{1,160}$`;
    # the distro as WSL spells it stays in `wslDistro`.
    distro_id = re.sub(r"[^A-Za-z0-9._-]", "_", distro[:64])
    environment = "shell:%s:%s:%s" % (sys.platform, distro_id or "-", shell)
    report = {
        "version": 1,
        "environment": environment,
        "platform": sys.platform,
        "shell": shell,
        "sessionId": opts["session"] or "",
        "detectedAt": int(time.time() * 1000),
        "checked": checked,
        "found": found,
    }
    if distro:
        report["wslDistro"] = distro
    file_name = re.sub(r"[^A-Za-z0-9._-]", "_", environment) + ".json"
    write_detection(os.path.join(terminal_home(opts), ".redlog", "tool-detection", file_name), report)
    trace("detect", "checked=%d found=%d ms=%d" % (len(checked), len(found), (time.monotonic() - started) * 1000))
    return 0


def write_detection(path, payload):
    """One writer per file name at a time is not guaranteed — two shells of one
    kind can open together — so the temporary name is this process's own, and
    the last `os.replace` wins whole."""
    tmp = "%s.%d.part" % (path, os.getpid())
    try:
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(tmp, "w") as fh:
            json.dump(payload, fh)
        os.replace(tmp, path)
    except OSError:
        try:
            os.unlink(tmp)
        except OSError:
            pass


def write_json(path, payload):
    if not path:
        return
    try:
        parent = os.path.dirname(path)
        if parent:
            os.makedirs(parent, exist_ok=True)
        tmp = path + ".part"
        with open(tmp, "w") as fh:
            json.dump(payload, fh)
        os.replace(tmp, path)
    except OSError:
        pass


# ── The outbox sender (#25) ─────────────────────────────────────────────────
#
# The shell's hot path writes each event to its outbox and goes back to the
# prompt; this process, one per shell, started once as the hook loads, does
# everything that can wait: build the JSON, POST it, keep it in `pending/` when
# RedLog cannot take it, build a relayed command's `command_end` from the
# relay's part file, and remove the relay's directory. What the prompt needs to
# say — a dropped event, a target the scope excludes — comes back through the
# status file, which the shell reads with `read` at the next prompt.
#
# The outbox is `<base>.<gen>.log`, append-only, written by the shell alone.
# Each record is a frame:
#
#     @RL1 <n> <len_1> ... <len_n>\n<field_1>...<field_n>\n
#
# lengths in bytes, so a field holds any byte (a command line with a newline,
# a directory that is not UTF-8). A frame is used only once all of it is
# there: a shell killed in the middle of one leaves a tail that is never read
# as an event. The fields, in order, are OUTBOX_FIELDS.
#
# The status file, `<base>.status`, is one line rewritten whole (rename):
#
#     <seq> <gen> <offset> <ok_seq> <drop_seq> <drop_reason> <scope_seq> <scope_target>
#
# `seq` is the last frame handled and `gen`/`offset` where the next one
# starts, so a sender started again resumes where this one stopped. Each frame
# is acknowledged after it was delivered, kept in `pending/` or dropped, never
# before: a sender killed between the POST and the acknowledgement sends that
# event again (at least once, never lost).

OUTBOX_MAGIC = b"@RL1 "
OUTBOX_FIELDS = ("subtype", "command", "extra", "shell", "tid", "wsl", "pane", "ttarget",
                 "builtin", "ms", "secs", "ident", "pid", "relay_dir", "finish", "cause", "seq")
# What `_redlog_send_event` capped the spool at: beyond it, loss over disk fill.
SPOOL_CAP = 5000


class OutboxFrameError(ValueError):
    pass


def read_frame(buf, pos):
    """(fields, next_pos) for the frame at `pos`, None when it is not all
    there yet. Raises OutboxFrameError when what is there is not a frame."""
    end = buf.find(b"\n", pos)
    if end < 0:
        head = bytes(buf[pos:pos + len(OUTBOX_MAGIC)])
        if len(buf) - pos > 4096 or not OUTBOX_MAGIC.startswith(head):
            raise OutboxFrameError("header")
        return None
    header = bytes(buf[pos:end])
    if not header.startswith(OUTBOX_MAGIC):
        raise OutboxFrameError("magic")
    try:
        numbers = [int(x) for x in header[len(OUTBOX_MAGIC):].split(b" ")]
    except ValueError:
        raise OutboxFrameError("lengths")
    if not numbers or numbers[0] != len(numbers) - 1 or any(n < 0 for n in numbers):
        raise OutboxFrameError("count")
    lengths = numbers[1:]
    start = end + 1
    stop = start + sum(lengths)
    if len(buf) < stop + 1:
        return None
    if buf[stop:stop + 1] != b"\n":
        raise OutboxFrameError("terminator")
    fields, at = [], start
    for n in lengths:
        fields.append(bytes(buf[at:at + n]))
        at += n
    record = dict(zip(OUTBOX_FIELDS, fields))
    for name in OUTBOX_FIELDS:
        record.setdefault(name, b"")
    return record, stop + 1


def _btext(value):
    return value.decode("utf-8", "replace")


def outbox_payload(rec, now_ms):
    """The event, as the shell's python builder (shell-common.sh) writes it,
    from the fields the shell put in the frame at the moment of the event."""
    ms = rec["ms"].decode("ascii", "replace")
    if ms.isdigit():
        stamp = int(ms)
    else:
        # bash 3.2 has no clock finer than a second (`secs`, from SECONDS). The
        # moment this frame is read is the moment it was written when the
        # sender is keeping up, so that is used while it is within the second
        # the shell named; otherwise the second itself.
        secs = rec["secs"].decode("ascii", "replace")
        if not secs.isdigit():
            stamp = now_ms
        else:
            base = int(secs) * 1000
            stamp = now_ms if base <= now_ms < base + 2000 else base
    data = {
        "subtype": _btext(rec["subtype"]),
        "command": _btext(rec["command"]),
        "shell": _btext(rec["shell"]),
        "pid": int(rec["pid"] or b"0"),
        "source_timestamp": stamp,
    }
    if rec["builtin"] == b"1":
        data["source"] = "builtin-terminal"
    for key, name in (("tid", "terminalId"), ("wsl", "wsl_distro"), ("pane", "tmux_pane"), ("ttarget", "tmux_target")):
        if rec[key]:
            data[name] = _btext(rec[key])
    if rec["relay_dir"]:
        # A relayed command's end: the body is in the relay's part file, which
        # `finish` waits for, and the fields the shell knew are its arguments.
        try:
            args = json.loads(_btext(rec["finish"]))
            opts = normalise(parse([])[0])
            opts.update({
                "stdout_part": os.path.join(_btext(rec["relay_dir"]), "stdout.json"),
                "exit_code": str(args.get("exit_code", 0)),
                "duration_sec": str(args.get("duration_sec", 0)),
                "cwd": args.get("cwd", ""),
                "command_id": args.get("command_id"),
                "command_line": args.get("command_line", ""),
                "captured_by": args.get("captured_by", "auto-relay"),
                "source": args.get("source"),
            })
            _await_relay(opts["stdout_part"], args.get("relay_pid"), float(opts["drain_timeout"]))
            opts["drain_timeout"] = "0"
            data.update(finish_event(opts))
            if rec["cause"].strip():
                data.update(json.loads(_btext(rec["cause"])))
        except (ValueError, TypeError, AttributeError):
            extra = _btext(rec["extra"])
            if extra.strip():
                data.update(json.loads(extra))
    else:
        extra = _btext(rec["extra"])
        if extra.strip():
            data.update(json.loads(extra))
    payload = {"agent_type": "shell", "data": data}
    try:
        ident = json.loads(_btext(rec["ident"])) if rec["ident"].strip() else None
        if isinstance(ident, dict) and "engagementId" in ident:
            payload["_identity"] = ident
    except ValueError:
        pass
    return payload


def _await_relay(part, relay_pid, timeout):
    """Wait, as `finish` would, for a relay's part, but not for one that can
    no longer come: the directory is gone (a subshell's exit removed it) or the
    relay that would write it has died. The shell's own `finish` waited out its
    drain timeout in both cases; here that wait would hold every event behind
    this one. What is sent is the same: the part, or the drain-timeout body."""
    deadline = time.time() + timeout
    pid = None
    try:
        pid = int(relay_pid) if relay_pid else None
    except (TypeError, ValueError):
        pid = None
    if pid is None:
        # The bash adapter leaves the relay's pid beside its part.
        try:
            with open(os.path.join(os.path.dirname(part), "pid")) as fh:
                pid = int(fh.read().strip())
        except (OSError, ValueError):
            pid = None
    while time.time() < deadline:
        if os.path.exists(part) or not os.path.isdir(os.path.dirname(part)):
            return
        if pid is not None:
            try:
                os.kill(pid, 0)
            except ProcessLookupError:
                # Gone: a part it wrote as it went is there now or never.
                time.sleep(0.05)
                return
            except OSError:
                pass
        time.sleep(0.01)


def _scope_target(head):
    """What `_redlog_take_scope_reply` accepts from the head of the answer."""
    prefix = '{"scope_excluded":"'
    if not head.startswith(prefix):
        return None
    target = head[len(prefix):].split('"', 1)[0]
    if target and len(target) <= 253 and re.fullmatch(r"[A-Za-z0-9._:-]+", target):
        return target
    return None


class OutboxSender:
    def __init__(self, opts):
        self.base = opts["spool"]
        self.redlog_dir = opts["redlog_dir"]
        # Always 127.0.0.1, whatever the shell asks: RedLog's API binds it
        # and refuses another Host (#284), so the WSL2 gateway is never
        # RedLog (#302). The sender carries the Bearer token, so no shell
        # variable (an inherited or direnv `_REDLOG_HOST`) can point it
        # elsewhere.
        self.host = "127.0.0.1"
        self.owner = int(opts["owner"]) if opts["owner"] else os.getppid()
        self.status_path = self.base + ".status"
        self.seq = self.gen = self.offset = self.ok_seq = self.drop_seq = self.scope_seq = 0
        self.drop_reason = self.scope_target = "-"
        self.live = os.path.exists(self.base + ".live")
        self.conn = None
        self.conn_key = None
        self._load_status()

    def _load_status(self):
        try:
            with open(self.status_path) as fh:
                parts = fh.read().split()
            self.seq, self.gen, self.offset, self.ok_seq, self.drop_seq = (int(x) for x in parts[:5])
            self.drop_reason = parts[5]
            self.scope_seq = int(parts[6])
            self.scope_target = parts[7]
        except (OSError, ValueError, IndexError):
            pass

    def _save_status(self):
        line = "%d %d %d %d %d %s %d %s\n" % (self.seq, self.gen, self.offset, self.ok_seq,
                                              self.drop_seq, self.drop_reason, self.scope_seq, self.scope_target)
        tmp = "%s.%d.part" % (self.status_path, os.getpid())
        try:
            fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
            try:
                os.write(fd, line.encode("ascii"))
            finally:
                os.close(fd)
            os.replace(tmp, self.status_path)
        except OSError:
            pass

    def _mark_live(self):
        """`<base>.live`, made the first time RedLog takes one of this shell's
        events. `ok_seq` cannot say it: a frame kept in `pending/` counts there
        too. The shell reads it to tell a terminal that was recording and lost
        RedLog from one that never reached it, which says nothing (owner,
        2026-12-27). Made before the status that acknowledges the frame, so a
        prompt that reads that status sees it."""
        if self.live:
            return
        try:
            os.close(os.open(self.base + ".live", os.O_WRONLY | os.O_CREAT, 0o600))
            self.live = True
        except OSError:
            pass

    def segment(self, gen):
        return "%s.%d.log" % (self.base, gen)

    # -- delivery, as `_redlog_send_event` decided it -----------------------

    def _endpoint(self):
        try:
            with open(os.path.join(self.redlog_dir, "api-port")) as fh:
                port = fh.read().strip()
            with open(os.path.join(self.redlog_dir, "api-token")) as fh:
                token = fh.read().strip()
        except OSError:
            return None
        return port, token

    def _post(self, port, token, body):
        """(status, head of the answer), or (None, None) when nothing answered."""
        import http.client
        key = (self.host, port)
        if self.conn is not None and (self.conn_key != key or self._stale()):
            self._close()
        if self.conn is None:
            try:
                self.conn = http.client.HTTPConnection(self.host, int(port), timeout=2)
            except ValueError:
                return None, None
            self.conn_key = key
        try:
            self.conn.request("POST", "/api/events", body,
                              {"Content-Type": "application/json", "Authorization": "Bearer " + token})
            response = self.conn.getresponse()
            head = response.read(300)
            response.read()
            if response.getheader("Connection", "").lower() == "close":
                self._close()
            return response.status, head.decode("utf-8", "replace")
        except (OSError, http.client.HTTPException):
            self._close()
            return None, None

    def _stale(self):
        """A kept-alive connection the server has closed since (RedLog's own
        idle timeout) reads as ready: start a new one rather than send on it.
        Checked before sending, never retried after, so an event is never sent
        twice by this."""
        sock = getattr(self.conn, "sock", None)
        if sock is None:
            return True
        try:
            return bool(select.select([sock], [], [], 0)[0])
        except (OSError, ValueError):
            return True

    def _close(self):
        if self.conn is not None:
            try:
                self.conn.close()
            except Exception:
                pass
        self.conn = None

    def _spool(self, body, stamp, shell_pid):
        pending = os.path.join(self.redlog_dir, "pending")
        try:
            if not os.path.isdir(pending):
                os.makedirs(pending, mode=0o700, exist_ok=True)
            waiting = sum(1 for name in os.listdir(pending) if name.endswith(".json"))
        except OSError:
            return False
        if waiting >= SPOOL_CAP:
            return None
        import secrets
        for _ in range(5):
            name = "%d.%s.redlog-send.%d.json" % (stamp * 1000000 + (self.seq % 1000000), shell_pid,
                                                 secrets.randbelow(1 << 30))
            path = os.path.join(pending, name)
            try:
                fd = os.open(path + ".tmp", os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
            except FileExistsError:
                continue
            except OSError:
                return False
            try:
                os.write(fd, body)
            finally:
                os.close(fd)
            try:
                os.replace(path + ".tmp", path)
            except OSError:
                return False
            return True
        return False

    def handle(self, rec):
        try:
            seq = int(rec["seq"] or b"0")
        except ValueError:
            seq = self.seq + 1
        now_ms = int(time.time() * 1000)
        try:
            payload = outbox_payload(rec, now_ms)
        except (ValueError, TypeError):
            # The python builder failed in the shell the same way: no event,
            # nothing spooled, nothing said.
            payload = None
        relay_dir = _btext(rec["relay_dir"]) if rec["relay_dir"] else ""
        if payload is not None:
            body = json.dumps(payload).encode("utf-8")
            endpoint = self._endpoint()
            status = None
            if endpoint:
                status, head = self._post(endpoint[0], endpoint[1], body)
                if status is not None and 200 <= status < 300:
                    self.ok_seq = seq
                    self._mark_live()
                    target = _scope_target(head or "") if payload["data"].get("subtype") == "command_start" else None
                    if target:
                        self.scope_seq, self.scope_target = seq, target
            if not (status is not None and 200 <= status < 300):
                if "_identity" in payload:
                    kept = self._spool(body, payload["data"]["source_timestamp"], _btext(rec["pid"]) or "0")
                    if kept:
                        self.ok_seq = seq
                else:
                    # `curl -f` exits 22 for an HTTP error: RedLog answered,
                    # and with no identity that is its 503 for no project.
                    self.drop_seq = seq
                    self.drop_reason = "no-project" if status is not None else "unreachable"
        if relay_dir and os.path.basename(relay_dir).startswith("redlog-relay."):
            import shutil
            shutil.rmtree(relay_dir, ignore_errors=True)
        self.seq = seq

    # -- the loop --------------------------------------------------------------

    def owner_alive(self):
        try:
            os.kill(self.owner, 0)
            return True
        except ProcessLookupError:
            return False
        except OSError:
            return True

    def run(self):
        waiter = _Waiter(os.path.dirname(self.base) or ".")
        waiter.watch(None)
        buf = bytearray()
        fh = None
        idle_since = time.time()
        while True:
            if fh is None:
                try:
                    fh = open(self.segment(self.gen), "rb")
                    waiter.watch(fh.fileno())
                    fh.seek(self.offset)
                    buf = bytearray()
                except FileNotFoundError:
                    fh = None
            progressed = False
            if fh is not None:
                chunk = fh.read(1 << 20)
                if chunk:
                    buf.extend(chunk)
                pos = 0
                while True:
                    try:
                        got = read_frame(buf, pos)
                    except OutboxFrameError:
                        # Not a frame: skip to the next one that starts a line.
                        at = buf.find(b"\n" + OUTBOX_MAGIC, pos + 1)
                        if at < 0:
                            got = None
                            if len(buf) - pos > (1 << 20):
                                self.offset += len(buf) - pos
                                pos = len(buf)
                            break
                        self.offset += at + 1 - pos
                        pos = at + 1
                        continue
                    if got is None:
                        break
                    rec, nxt = got
                    self.handle(rec)
                    self.offset += nxt - pos
                    pos = nxt
                    progressed = True
                    self._save_status()
                del buf[:pos]
                if not chunk and not buf and os.path.exists(self.segment(self.gen + 1)):
                    # The shell has moved on. Anything written to this one
                    # before it did is read above; read once more to be sure.
                    more = fh.read()
                    if not more:
                        fh.close()
                        fh = None
                        try:
                            os.unlink(self.segment(self.gen))
                        except OSError:
                            pass
                        self.gen += 1
                        self.offset = 0
                        self._save_status()
                        continue
                    buf.extend(more)
                    continue
                if chunk:
                    continue
            if progressed:
                idle_since = time.time()
            if not self.owner_alive():
                # Whatever the shell wrote before it went has been read: the
                # loop above runs until a read returns nothing.
                if fh is not None:
                    rest = fh.read()
                    if rest:
                        buf.extend(rest)
                        continue
                break
            if waiter.blocking:
                waiter.wait(0.5)
            else:
                waiter.wait(0.01 if time.time() - idle_since < 2 else 0.2)
        self._close()
        if fh is not None:
            fh.close()
        for path in (self.segment(self.gen), self.status_path, self.base + ".live", self.base + ".lock"):
            try:
                os.unlink(path)
            except OSError:
                pass
        return 0


class _Waiter:
    """Sleeps until the outbox changes or the timeout passes: kqueue on macOS
    and the BSDs (the directory, for a new segment, and the segment being
    read, for an append), inotify on Linux (the directory, through ctypes),
    a short sleep anywhere else."""

    def __init__(self, directory):
        self.kq = self.dir_fd = self.ino = None
        try:
            if hasattr(select, "kqueue"):
                self.dir_fd = os.open(directory, os.O_RDONLY)
                self.kq = select.kqueue()
            elif sys.platform.startswith("linux"):
                import ctypes
                libc = ctypes.CDLL(None, use_errno=True)
                ino = libc.inotify_init1(0o4000 | 0o2000000)  # IN_NONBLOCK | IN_CLOEXEC
                # IN_MODIFY | IN_CREATE | IN_MOVED_TO
                if ino >= 0 and libc.inotify_add_watch(ino, directory.encode(), 0x2 | 0x100 | 0x80) >= 0:
                    self.ino = ino
        except (OSError, AttributeError, ValueError):
            self.kq = self.ino = None

    @property
    def blocking(self):
        return self.kq is not None or self.ino is not None

    def watch(self, fileno):
        """Registered before the file is read, so an append made after the
        last read is always reported."""
        if self.kq is None:
            return
        changes = [select.kevent(self.dir_fd, filter=select.KQ_FILTER_VNODE,
                                 flags=select.KQ_EV_ADD | select.KQ_EV_CLEAR,
                                 fflags=select.KQ_NOTE_WRITE)]
        if fileno is not None:
            changes.append(select.kevent(fileno, filter=select.KQ_FILTER_VNODE,
                                         flags=select.KQ_EV_ADD | select.KQ_EV_CLEAR,
                                         fflags=select.KQ_NOTE_WRITE | select.KQ_NOTE_EXTEND))
        try:
            self.kq.control(changes, 0, 0)
        except OSError:
            self.kq = None

    def wait(self, timeout):
        if self.kq is not None:
            try:
                self.kq.control(None, 4, timeout)
            except OSError:
                time.sleep(min(timeout, 0.01))
            return
        if self.ino is not None:
            try:
                if select.select([self.ino], [], [], timeout)[0]:
                    os.read(self.ino, 65536)
            except OSError:
                time.sleep(min(timeout, 0.01))
            return
        time.sleep(timeout)


def sender_cmd(argv):
    """`sender --spool BASE --redlog-dir DIR --owner PID`.

    `--host H` is accepted and ignored: a shell still running the hooks of
    the first version of this sender passes it, and the sender posts to
    127.0.0.1 only."""
    opts = {"spool": None, "redlog_dir": None, "owner": None, "host": None}
    flags = {"--spool": "spool", "--redlog-dir": "redlog_dir", "--owner": "owner", "--host": "host"}
    i = 0
    while i < len(argv):
        if argv[i] not in flags or i + 1 >= len(argv):
            return 2
        opts[flags[argv[i]]] = argv[i + 1]
        i += 2
    if not opts["spool"] or not opts["redlog_dir"]:
        return 2
    import fcntl
    try:
        lock = os.open(opts["spool"] + ".lock", os.O_WRONLY | os.O_CREAT, 0o600)
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except OSError:
        # Another sender has this outbox already.
        return 0
    try:
        os.setpgid(0, 0)
    except OSError:
        pass
    sender = OutboxSender(opts)
    # Ready: the shell waits for this file before it trusts the outbox.
    sender._save_status()
    # What it imports later, while the library it was started from is there: a
    # Python upgrade under an open shell ended it between a row that was
    # delivered and the note that it was, and the next one sent it again.
    import encodings.ascii  # noqa: F401
    import encodings.idna  # noqa: F401
    import encodings.latin_1  # noqa: F401
    import http.client  # noqa: F401
    import secrets  # noqa: F401
    import shutil  # noqa: F401
    return sender.run()


def main():
    modes = {"run": run, "pty": pty_pipe, "finish": finish,
             "classify": classify, "policy": policy_field,
             "state": state_cmd, "detect": detect_cmd, "boot": boot_cmd,
             "pager": pager_mode, "sender": sender_cmd, "warm": warm}
    mode = modes.get(sys.argv[1]) if len(sys.argv) > 1 else None
    if mode is None:
        sys.stderr.write(__doc__)
        return 2
    if mode is not run:
        return mode(sys.argv[2:])
    # SIGINT is deliberately left alone: the command is in the relay's
    # foreground process group and receives the Ctrl-C itself, so the relay
    # dying with it is the right behaviour — and `proc.wait()` below still
    # reports the status the shell should see.
    return run(sys.argv[2:])


if __name__ == "__main__":
    sys.exit(main())
