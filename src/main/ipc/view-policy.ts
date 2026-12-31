/**
 * #315 gap 3: what each IPC channel may do while a bundle view is open.
 *
 * A view shows someone else's bundle, read-only. The owner's ruling is that
 * read-only means no writes: nothing the view does may change the evidence, a
 * project, or OS state RedLog owns (config, hooks, plugins, prefs, the files
 * under the project and the app's own folders). So a channel is `allow` only
 * when it reads, navigates, or drives window chrome; everything else is `deny`,
 * and a channel that is unclear is `deny`.
 *
 *   allow  read-only queries of the open database, navigation (open, close,
 *          list projects), window and app chrome that saves nothing, the
 *          context menu, and the clipboard for text the operator selected.
 *   deny   writes of any kind: export plans, approvals and
 *          delivery marks, notes, pins, markers, screenshots, scope edits,
 *          signing and anchoring, config and prefs saves, hooks, plugins,
 *          capture, the browser, terminals and cast replay, reveal and
 *          open-folder, and links out of the app.
 *
 * The one export allowed in a view is the bundle view's own re-export
 * (`bundleView:reexport`, below), by the owner's ruling: it is the reason to
 * open a view at all, and it writes nothing this rule protects.
 *
 * A channel that reads a file the config names outside the project (the scope
 * file, storage paths) is `deny` too: in a view the config is the bundle's, so
 * the path is a claim of the bundle's, not a file of this machine to read.
 *
 * Cast replay (`terminal:replay*`) and the content readers (`content:*`,
 * `httpBody:read`) read sidecar files, not rows of the database. They are
 * `allow`: in a view each reads only through the view's files
 * (bundle-import/resolver.ts), by a SHA-256 the verified manifest lists, and
 * never by a path a row names. Saving or copying content out (`content:save`,
 * `content:copySaved`) and the cast index (`casts:*`, built at capture time)
 * stay `deny`.
 *
 * The gate (gate.ts) reads this table on every call. Outside a view both kinds
 * run unchanged. A channel missing from it cannot be registered, and is refused
 * in every mode if it is ever reached; test/ipc-view-policy.test.ts keeps the
 * table and the registrations equal in both directions.
 *
 * Archived projects (Spec 073 FR-032) are not a view and do not read this
 * table: they keep their own read-only rules.
 */
export type ViewPolicy = 'allow' | 'deny'

const allow = 'allow' as const
const deny = 'deny' as const

export const IPC_VIEW_POLICY: Readonly<Record<string, ViewPolicy>> = Object.freeze({
  // --- agents: AI-session sources and the cause bridge ---
  'agents:causeBridge': allow,
  'agents:sessions': allow,
  'agents:setCauseBridge': deny,
  'agents:sources': allow, // directory existence only, for the open config's AI-source roots or absolute roots the page names; no file content, no write. A view opens with RedLog's own config (viewConfig), so in a view those roots are the defaults, never the bundle's

  // --- app chrome: updates, quit and tray wording, the CLI path ---
  'app:autoCheckForUpdates': allow,
  'app:cancelUpdate': allow,
  'app:checkForUpdates': allow, // the operator's press in About; the download is the app's own, not the view's
  'app:cliPath': allow,
  'app:installUpdate': deny, // replaces the installed app
  'app:openExternal': deny, // a link from a bundle opens the operator's browser
  'app:quit': allow,
  'app:setQuitText': allow,
  'app:setTrayText': allow,
  'app:takeUpdateOutcome': allow,
  'app:updateStatus': allow,

  // --- artifacts: files added to the project, and reveal ---
  'artifacts:add': deny,
  'artifacts:addDropped': deny,
  'artifacts:reveal': deny,

  // --- bundle views (C3.2(a)): importing writes the app's views folder ---
  'bundleView:cancel': deny,
  // The one way out of a view; it stops the view and writes nothing.
  'bundleView:close': allow,
  // Removes a view's folder: outside a view only.
  'bundleView:delete': deny,
  // The view's own tables, read-only: its stubs and flagged values.
  'bundleView:inexact': allow,
  // The open view's banner, from its own view-complete.json.
  'bundleView:info': allow,
  // The finished views' ids and view-complete.json, for the picker; reads only.
  'bundleView:list': allow,
  // Opening another view from a view: close this one first.
  'bundleView:open': deny,
  'bundleView:pickAndImport': deny,
  // B2d-2, the owner's ruling: re-export is allowed in a view. It reads the
  // view read-only (its verified copy, and its database through a read-only
  // connection in the re-export worker) and writes only a new folder inside
  // the folder the operator picks, refused when that folder is in or under
  // userData (the views and the app's own files), the projects root or the
  // view. It writes no project database and no view database, and saves no
  // config or prefs: the mask words are read from the chosen project's
  // config.yaml, never written. Main re-checks every choice the renderer
  // sends (bundle-view.ts) before the folder dialog opens.
  'bundleView:reexport': allow,
  // Stops that re-export; it removes only the folders the re-export made.
  'bundleView:reexportCancel': allow,
  // Reads the keys folder's file names and public keys, the projects index
  // and one project's config.yaml, and the view's manifest; writes nothing.
  'bundleView:reexportSigners': allow,
  'bundleView:withheld': allow,

  // --- capture browser and proxy ---
  'browser:detect': allow,
  'browser:launch': deny,
  'browser:list': allow,
  'browser:status': allow,
  'browser:stop': deny,
  'cdp:getTab': deny,
  'cdp:setPort': deny,
  'httpCapture:checkChain': deny,
  'httpCapture:start': deny,
  'httpCapture:status': allow,
  'httpCapture:stop': deny,
  'httpCapture:verifyInBrowser': deny,

  // --- capture health, spool, prerequisites, storage, tool detection ---
  'capture:clearUnattributedSpool': deny,
  'capture:health': allow,
  'capture:openPrerequisiteFix': deny, // opens System Settings
  'storage:breakdown': deny, // walks the sidecar files, against the scope from the scope file config.yaml names
  'storage:cleanLarge': deny,
  'tools:detection': allow,
  'tools:rescan': deny,

  // --- cast replay: reads cast files, opened through the resolver in view PR 1 ---
  'casts:readRange': deny,
  'casts:search': deny,
  'casts:status': deny,

  // --- chain: verify and read; anchoring and upgrading write ---
  'chain:anchorNow': deny,
  'chain:anchors': allow,
  'chain:length': allow,
  'chain:upgrade': deny,
  'chain:verify': allow,

  // --- clipboard and the context menu (ruling: operator-selected text only) ---
  'clipboard:readText': allow,
  'clipboard:writeText': allow,
  'content:copySaved': deny, // reads a sidecar file, like content:* below
  'ui:contextMenu': allow, // a click only returns the item's id; see context-menu.ts

  // --- config, profiles, redaction ---
  'config:exportProfile': deny,
  'config:get': allow,
  'config:importProfile': deny,
  'config:patch': deny,
  'config:save': deny,
  'environment:scan': allow, // machine state: hook detection, PATH lookups, one connect to 127.0.0.1; reads nothing of the view's and writes nothing
  'redaction:stopped': allow,
  'redaction:testWords': allow,

  // --- event content readers: in a view, through the view's files only ---
  'content:anchor': allow,
  'content:find': allow,
  'content:list': allow,
  'content:read': allow,
  'content:resolveAnchor': allow,
  'content:save': deny, // writes a file
  'content:scanPreview': allow,
  'httpBody:read': allow,

  // --- export and delivery ---
  'data:approveRawTranscripts': deny,
  'data:executeExportPlan': deny,
  'data:exportDestination': deny,
  'data:pickExportDir': deny,
  'data:rawTranscriptPreview': deny,
  'data:recentExport': deny,
  'data:resolveExportPlan': deny,
  'data:revealExport': deny,
  'data:withdrawRawTranscripts': deny,
  'delivery:activitySelection': allow,
  'delivery:answer': deny,
  'delivery:changeActivitySelection': deny,
  'delivery:isExcluded': allow,
  'delivery:listRules': allow,
  'delivery:removeRule': deny,
  'delivery:setExcluded': deny,

  // --- debug log (machine-wide switch) ---
  'debug:reveal': deny,
  'debug:set': deny,
  'debug:status': allow,

  // --- the local API (C3.2): the port is read, and moving it rebinds the
  //     server and saves ~/.redlog/api-prefs.json; rotating the token
  //     replaces it and revokes the project's legacy token ---
  'localApi:rotateToken': deny,
  'localApi:setPort': deny,
  'localApi:status': allow,

  // --- events: the views' queries; notes, pins and exclusions write ---
  'events:activityMembers': allow,
  'events:activityPage': allow,
  'events:aggregateTargets': allow,
  'events:annotatedIds': allow,
  'events:attributionStats': allow,
  'events:bodyIndexStatus': allow,
  'events:causalChain': allow,
  'events:cleanupTodoIds': allow,
  'events:commandEnds': allow,
  'events:commandEvidence': allow,
  'events:commandOutput': allow,
  'events:count': allow,
  'events:distinctAgentTypes': allow,
  'events:distinctHosts': allow,
  'events:excludeActivityMatches': deny,
  'events:getById': allow,
  'events:getCount': allow,
  'events:getNote': allow,
  'events:matchIds': allow,
  'events:pins': allow,
  'events:query': allow,
  'events:queryByFlowId': allow,
  'events:queryHttpFlowPage': allow,
  'events:queryPage': allow,
  'events:queryScreenshotPage': allow,
  'events:runQuery': allow,
  'events:setNote': deny,
  'events:setPinned': deny,
  'events:sourceSessions': allow,
  'events:span': allow,
  'events:streamCompletion': allow,
  'events:toolCauseEvidence': allow,
  'events:toolCounterparts': allow,
  'events:toolTargets': allow,
  'http:backgroundHosts': allow,
  'loot:countIsPartial': allow,
  'loot:getCount': allow,
  'loot:rules': allow,

  // --- shell hooks, terminal app, local footprint ---
  'hookConfig:get': allow,
  'hookConfig:pickPath': deny,
  'hookConfig:save': deny,
  'hooks:detect': allow,
  'hooks:install': deny,
  'hooks:installPreview': allow,
  'hooks:removeRetiredLines': deny,
  'hooks:setTerminalApp': deny,
  'hooks:terminalPolicy': allow,
  'hooks:uninstall': deny,
  'local:caExport': deny,
  'local:caInstall': deny,
  'local:caRemove': deny,
  'local:footprint': allow,
  'local:restore': deny,

  // --- HUD: window chrome is allowed; marks and saved prefs are not ---
  'hudPrefs:get': allow,
  'hudPrefs:set': deny,
  'overlay:addMarker': deny,
  'overlay:autosize': allow,
  'overlay:beginMarker': deny,
  'overlay:getPrefs': allow,
  'overlay:hide': allow,
  'overlay:isVisible': allow,
  'overlay:mouseEnter': allow,
  'overlay:mouseLeave': allow,
  'overlay:moveToCorner': deny, // saves the HUD position to prefs
  'overlay:quickMark': deny,
  'overlay:releaseFocus': allow,
  'overlay:setPassThrough': deny, // saves the pass-through pref
  'overlay:toggle': deny, // shows the HUD, which has nothing to show in a view; the tray's HUD item is disabled there too

  // --- status ---
  'ip:getStatus': allow,
  'pivots:getActive': allow,
  'recording:get': allow,
  'recording:toggle': deny,
  'visibility:signals': allow,

  // --- markers and screenshots ---
  'marker:amend': deny,
  'marker:amendments': allow,
  'marker:create': deny,
  'screenshot:capture': deny,
  'screenshot:deleteFile': deny,
  'screenshot:discardPaste': deny,
  'screenshot:paste': deny,

  // --- operators ---
  'operator:signingKey': deny, // reads this machine's key store for the open config's operator id: in a view, the bundle's claim
  'operators:list': allow,

  // --- plugins ---
  'plugins:eventTypes': allow,
  'plugins:grant': deny,
  'plugins:installOfficialAgent': deny,
  'plugins:list': allow,
  'plugins:officialAgents': allow,
  'plugins:openFolder': deny,
  'plugins:reload': deny,
  'plugins:revoke': deny,
  'plugins:setEnabled': deny,
  'plugins:testSample': deny,
  'plugins:uninstallOfficialAgent': deny,

  // --- projects: navigation is allowed; anything that changes one is not ---
  'project:active': allow,
  'project:archive': deny,
  'project:availableBytes': allow,
  'project:backup': deny,
  'project:cancelOpen': allow,
  'project:canRestoreIndex': allow,
  'project:close': allow,
  'project:create': deny,
  'project:delete': deny,
  'project:inheritableScope': allow,
  'project:list': allow,
  'project:open': allow,
  'project:recover': deny,
  'project:rename': deny,
  'project:restore': deny,
  'project:restoreIndex': deny,
  'project:root': allow,
  'project:scopeSummaries': allow,
  'project:unarchive': deny,

  // --- runtime installs and WSL ---
  'runtime:cancelInstall': allow,
  'runtime:install': deny,
  'runtime:preflight': allow,
  'wsl:getNetworkMode': allow,
  'wsl:installHook': deny,
  'wsl:installPreview': allow,
  'wsl:listDistros': allow,
  'wsl:runDiagnostics': deny, // runs commands inside the distro
  'wsl:uninstallHook': deny,

  // --- scope ---
  'scope:addTarget': deny,
  'scope:fileInForce': deny, // reads the scope file config.yaml names, which can be outside the project
  'scope:getLastRecompute': allow,
  'scope:getObservationCount': allow,
  'scope:getObservations': allow,
  'scope:isConfigured': allow,
  'scope:policy': deny, // the same scope file, through snapshotScope
  'targetContext:get': allow,
  'targetContext:set': deny,

  // --- in-app terminals ---
  'terminal:ack': deny,
  'terminal:kill': deny,
  'terminal:list': deny,
  'terminal:replay': allow,
  'terminal:replayAtTime': allow,
  'terminal:replaySession': allow,
  'terminal:resize': deny,
  'terminal:shells': deny,
  'terminal:spawn': deny,
  'terminal:write': deny
})

/** The policy for a channel, or undefined when the table does not name it.
 *  Own keys only, so `constructor` or `__proto__` is never a policy. */
export function viewPolicyOf(channel: string): ViewPolicy | undefined {
  return Object.prototype.hasOwnProperty.call(IPC_VIEW_POLICY, channel) ? IPC_VIEW_POLICY[channel] : undefined
}
