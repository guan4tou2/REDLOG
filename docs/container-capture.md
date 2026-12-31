# Recording a shell in a container (Exegol, Kali Docker)

> **Status:** current
> **Scope:** shells in a container on the machine that runs RedLog
> **Last verified:** 2026-12-25, macOS with OrbStack (Docker Engine 29.8.2, Linux arm64 VM); native Linux and Windows not run (#163)

A shell inside a container records through the spool. The container sees a
`~/.redlog` that holds two things: the open project's identity and the spool
directory. It has no token, so the hook does not call the API. It writes each
command to the spool. RedLog reads the spool when a project opens and then
every 30 seconds, and writes the commands to the project.

## What is recorded

Each command gives the same rows as a shell on this machine whose RedLog is
not reachable:

- `command_start` and `command_end`, with the command text, exit status,
  duration, working directory, shell name and terminal id
- the time the command ran (`source_timestamp`), not the time it was replayed

What is not recorded:

- The output. Output goes to RedLog through the live API, which needs the
  token. The rows say `completeness: metadata-only`.
- Which container it came from. The event schema has no origin field for a
  shell row. The row's `hostname` is the machine that runs RedLog. The rows
  are told apart from this machine's shells only by their terminal id and
  `pid`.

Rows from the spool carry `_ingest.door: legacy-handoff`.

## Why the spool and not the API

- The API answers only on 127.0.0.1. RedLog does not listen on any other
  address, and this guide does not change that. On Linux a container reaches
  `host.docker.internal` through the Docker bridge, not the host's loopback,
  so it cannot reach the API without a wider bind.
- The API needs the token, and the token is not least-privileged. It can
  read every event, export the evidence bundle, sanitise recorded output and
  switch recording. No append-only credential exists yet (Spec 071 FR-070,
  task T041). The token stays on this machine and out of every container.
- A container cannot mount `~/.redlog`. The token, the signing keys and the
  projects are there.
- A container cannot mount `~/.redlog/active-identity.json` on its own.
  RedLog replaces that file with a rename. A Linux bind mount of a single file
  keeps the old file: after a project switch, and after the project closed,
  the container still read the old project and stamped its commands for it.
  RedLog wrote them into that project the next time it opened. A directory
  mount sees the new file and sees it go.

So RedLog keeps a copy of the identity in `~/.redlog/container/`, a directory
that holds nothing else. It writes the copy when a project opens and removes
it when the project closes.

## Set up

1. Open the project in RedLog. Then check the share on the host:

   ```bash
   ls -a ~/.redlog/container
   ```

   The list is `active-identity.json` and `pending`. `pending` is an empty
   mount point.

2. Copy the hook files into a directory of their own. The installed copies
   are in `~/.redlog`. Copy them again after you update RedLog.

   ```bash
   mkdir -p ~/redlog-container-hooks
   cd ~/.redlog
   cp shell-common.sh redlog-relay.py redlog-session.py terminal_app.py command-class.json ~/redlog-container-hooks/
   cp shell-bash-hook.sh ~/redlog-container-hooks/                    # if the bash hook is installed
   cp shell-hook.zsh ~/redlog-container-hooks/shell-zsh-hook.zsh      # if the zsh hook is installed
   ```

   The same files are in `hooks/` of a RedLog checkout.

3. Start the container with three mounts. Use `--mount`, not `-v`: `-v`
   creates a missing host path as an empty directory, which hides a mistake.

   ```bash
   docker run -it --rm \
     --mount type=bind,src="$HOME/.redlog/container",dst=/root/.redlog,readonly \
     --mount type=bind,src="$HOME/.redlog/pending",dst=/root/.redlog/pending \
     --mount type=bind,src="$HOME/redlog-container-hooks",dst=/opt/redlog-hooks,readonly \
     kalilinux/kali-rolling bash
   ```

   The first mount is read-only, so the container cannot change the identity.
   The second mount puts the host spool over the empty mount point.

4. Load the hook in the container's shell, and add the same line to the
   container's `~/.bashrc` or `~/.zshrc`:

   ```bash
   source /opt/redlog-hooks/shell-bash-hook.sh      # bash
   source /opt/redlog-hooks/shell-zsh-hook.zsh      # zsh
   ```

   The hook prints nothing. A shell that has never reached RedLog's API is
   not told RedLog is unreachable, and a container never reaches it: its
   commands go to the spool. `redlog status` says `RedLog not reachable`
   there, which is expected.

5. Check it. In the container:

   ```bash
   ls -a ~/.redlog
   id
   ```

   The list shows `active-identity.json` and `pending` only. Within 30
   seconds `id` is on the Timeline. The spool on the host is empty again
   after the drain:

   ```bash
   ls ~/.redlog/pending
   ```

Do not delete `~/.redlog/pending` or `~/.redlog/container` while a
container runs. A running container keeps the directory it mounted. After the
host makes a new one, the container writes into the deleted one, and those
commands are lost without a message. Start the container again after either
directory was replaced.

### Exegol

Exegol adds volumes only when it creates a container, with `-V`
(`host path:container path[:ro]`). Exegol's default shell is zsh.

```bash
exegol start redlog-box full \
  -V "$HOME/.redlog/container:/root/.redlog:ro" \
  -V "$HOME/.redlog/pending:/root/.redlog/pending" \
  -V "$HOME/redlog-container-hooks:/opt/redlog-hooks:ro"
```

Then add `source /opt/redlog-hooks/shell-zsh-hook.zsh` to `/root/.zshrc` in
the container. This Exegol command has not been run; the same mounts were run
with `docker run`.

### What the hook needs in the container

bash or zsh, and nothing else. The test runs used `kalilinux/kali-rolling`
and `debian:stable-slim`, which have no python3 and no curl: every command was
kept. With python3 present the behaviour is the same, because output needs
the API.

Cost per command, measured from typing a line to the next prompt over a PTY,
20 commands each, `kalilinux/kali-rolling` on OrbStack (Apple silicon):

| Shell | Without the hook | With the hook |
|---|---|---|
| bash 5.3 | 0.3 ms median | 8 to 12 ms median, at most 19 ms |
| zsh 5.9 | 0.3 ms median | 5 ms median, at most 8 ms |

The hook makes no network call in a container, so nothing waits on a
timeout.

## Linux and Windows

- **Docker Desktop and OrbStack (macOS).** Files that the container's root
  writes appear on the host as owned by you. This is what was run.
- **Rootful Docker on Linux (not run).** Files that the container's root
  writes into `~/.redlog/pending` are owned by root, mode 0600. RedLog runs as
  you and cannot read them, so they wait in the spool and are never written.
  Use rootless Docker or Podman, where the container's root is you on the
  host, or run the container as your user with
  `--user "$(id -u):$(id -g)" -e HOME=/home/op` and mount at
  `/home/op/.redlog`.
- **Docker Desktop on Windows with WSL (not run).** The spool RedLog reads is
  the Windows profile's `.redlog\pending`. The mounts must name that
  directory and `.redlog\container`.

These checks are logged on #163.

## Stop recording a container

There is no credential to revoke: the container never had one.

- Close the project in RedLog. The identity copy goes, and the container's
  hook keeps nothing from then on. The shell prints nothing: it has never
  reached RedLog's API, and only a terminal that has is told it stopped
  recording. Open the project again and the next command is kept.
- Pause recording. Commands that ran during a recorded pause are dropped when
  the spool is read.
- Stop the container, or start it again without the mounts.

## What the container can do with these mounts

- Write files into the host spool. RedLog writes from the spool only the
  kinds the spool may write (the same rule as a local hook's spool), reads
  only regular files, and keeps a file stamped for another project until that
  project opens. A symbolic link, FIFO, device or directory is moved into
  `pending/quarantine/_unknown/` unread.
- Read and delete files waiting in the host spool. While RedLog runs, the
  spool holds only events a host shell could not deliver in the last 30
  seconds; while it is closed, it holds every command typed since.
- Read the project id and operator id. It cannot read the token, the keys or
  any project data.

## Remote machines

A shell on another machine, such as a jump box reached through a reverse
tunnel, is not supported. That needs a credential that can only append to one
project (Spec 071 FR-130 to FR-134, task T107). The token must not be copied
to another machine.
