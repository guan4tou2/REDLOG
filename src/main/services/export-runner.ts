import fs from 'node:fs'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { Worker, MessageChannel } from 'node:worker_threads'
import type { ExportTask, ExportTaskResult } from '../../core/export-task'
import { writeExportSeal } from '../../core/bundle-export'
import { pluginDeliveryLiterals } from '../../core/redaction'

/** What a json / ndjson / timeline / HAR export hands over before the file is
 *  published: the SHA-256 of the staged file. */
export type BeforePublish = (artifact: { sha256: string }) => void

export type ExportTaskRunner = (task: ExportTask, isAllowed?: (completed?: boolean) => boolean, beforePublish?: BeforePublish) => Promise<ExportTaskResult>

function sha256OfFile(file: string): string {
  const hash = createHash('sha256')
  const fd = fs.openSync(file, 'r')
  try {
    const buffer = Buffer.allocUnsafe(1 << 20)
    for (let n = fs.readSync(fd, buffer, 0, buffer.length, null); n > 0; n = fs.readSync(fd, buffer, 0, buffer.length, null)) hash.update(buffer.subarray(0, n))
  } finally { fs.closeSync(fd) }
  return hash.digest('hex')
}

/** Only plan metadata crosses back into main. Payloads and expensive bundle/HAR
 * work stay in a read-only worker; unpublished outputs belong to one private
 * staging directory until the main thread rechecks current project/policy. */
export const runExportTask: ExportTaskRunner = async (input, isAllowed = () => true, beforePublish) => {
  const outDir = input.kind === 'plan' || input.kind === 'validate' || input.kind === 'logged-digest' ? null
    : input.kind === 'bundle' || input.kind === 'direct-bundle' ? input.options.outRoot : input.outDir
  let stagedFd: number | undefined
  let stage: string | undefined
  let identity: fs.BigIntStats | undefined
  if (outDir) {
    fs.mkdirSync(outDir, { recursive: true })
    stage = fs.mkdtempSync(path.join(outDir, '.redlog-export-'))
    fs.chmodSync(stage, 0o700)
    identity = fs.lstatSync(stage, { bigint: true })
  }
  const ownedStage = () => {
    if (!stage || !identity) return false
    try {
      const now = fs.lstatSync(stage, { bigint: true })
      return now.isDirectory() && now.dev === identity.dev && now.ino === identity.ino
    } catch { return false }
  }
  // The staged file is opened here, not in the worker, so that terminating a
  // worker mid-write cannot leave a descriptor behind: it is closed in `finally`.
  const stagedEventFile = () => {
    const file = path.join(stage!, 'events.part')
    stagedFd = fs.openSync(file, 'wx', 0o600)
    return { file, fd: stagedFd }
  }
  const entry = path.join(__dirname, 'export-worker.js')
  // Source tests use the production worker built by pretest; packaged code is
  // emitted beside it. No TypeScript loader or test-only execution branch.
  const workerFile = fs.existsSync(entry) ? entry : path.resolve(__dirname, '../../../out/main/export-worker.js')
  let worker: Worker | undefined
  let channel: MessageChannel | undefined
  let timer: ReturnType<typeof setInterval> | undefined
  try {
    if (!isAllowed()) throw new Error('project-changed')
    // A bundle is masked in the worker, which has no plugins: the literal
    // denylist entries registered here go with it (Spec 077 ruling 47).
    const task: ExportTask = input.kind === 'bundle' || input.kind === 'direct-bundle'
      ? { ...input, pluginLiterals: input.pluginLiterals ?? pluginDeliveryLiterals(), options: { ...input.options, outRoot: stage } }
      : input.kind === 'har' || input.kind === 'api-har' ? { ...input, outDir: stage! }
      : input.kind === 'events' ? { ...input, outDir: stage!, ...stagedEventFile() } : input
    // A bundle's seal is the one chained row the worker asks main for. The
    // worker's database is read-only, so it asks here and blocks until the row
    // comes back on `sealChannel` (export-worker.ts). A json / ndjson / timeline
    // / HAR export is sealed here too, but by `beforePublish`, not by the worker.
    const sealChannel = new MessageChannel()
    const sealSignal = new SharedArrayBuffer(4)
    channel = sealChannel
    worker = new Worker(workerFile, { workerData: { task, sealPort: sealChannel.port2, sealSignal }, transferList: [sealChannel.port2] })
    const reply = await new Promise<ExportTaskResult>((resolve, reject) => {
      let settled = false
      const fail = (error: Error) => { if (!settled) { settled = true; reject(error) } }
      worker!.once('error', fail)
      worker!.once('exit', code => fail(new Error(`Export worker exited before delivery (${code})`)))
      worker!.on('message', (message: { result?: ExportTaskResult; error?: string; seal?: { engagementId: string; data: Record<string, unknown> } }) => {
        if (settled) return
        if (message.seal) {
          let answer: { row?: Record<string, unknown>; error?: string }
          try {
            if (input.kind !== 'bundle' && input.kind !== 'direct-bundle') throw new Error('Only a bundle export is sealed')
            if (!isAllowed()) throw new Error('project-changed')
            answer = { row: writeExportSeal(message.seal.engagementId, message.seal.data) }
          } catch (error) { answer = { error: (error as Error).message } }
          sealChannel.port1.postMessage(answer)
          const signal = new Int32Array(sealSignal)
          Atomics.store(signal, 0, 1)
          Atomics.notify(signal, 0)
          return
        }
        settled = true
        if (message.error || !message.result) reject(new Error(message.error ?? 'Invalid export worker result'))
        else resolve(message.result)
      })
      timer = setInterval(() => {
        try { if (!isAllowed()) fail(new Error('project-changed')) } catch (error) { fail(error as Error) }
      }, 25)
    })
    if (!isAllowed(true)) throw new Error('project-changed')
    if ('plan' in reply || 'validation' in reply || 'loggedDigest' in reply) return reply
    if (!stage || !outDir || !ownedStage()) throw new Error('Export staging directory changed')
    const artifact = path.resolve(reply.artifactPath)
    const relative = path.relative(stage, artifact)
    if (!relative || relative.startsWith('..') || path.isAbsolute(relative) || fs.lstatSync(artifact).isSymbolicLink()) throw new Error('Invalid export artifact path')
    // Sealed after the completion checks above and before anything is published
    // (Spec 077 S19 a): a seal that cannot be written fails the export and the
    // `finally` removes the stage; a publication that fails after it leaves the
    // row, which is not undone.
    if (beforePublish && (input.kind === 'events' || input.kind === 'har')) {
      if (!isAllowed()) throw new Error('project-changed')
      beforePublish({ sha256: sha256OfFile(artifact) })
    }
    if (input.kind === 'events') {
      // Same names the in-process writer used: second-resolution timestamp, a
      // numeric suffix on collision, and never a name an earlier export's
      // manifest already claims.
      const timestamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
      for (let suffix = 1; ; suffix++) {
        const file = path.join(outDir, `redlog-${timestamp}${suffix === 1 ? '' : '-' + suffix}.${input.format === 'markdown' ? 'md' : input.format}`)
        if (fs.existsSync(file + '.manifest.json')) continue
        try { fs.linkSync(artifact, file) }
        catch (error) { if ((error as NodeJS.ErrnoException).code === 'EEXIST') continue; throw error }
        fs.unlinkSync(artifact)
        return { artifactPath: file }
      }
    }
    if (input.kind === 'direct-bundle') {
      // The name the in-process API export gives: bundle-<ts>, then -2, -3 …
      const base = path.join(outDir, path.basename(artifact))
      let target = base
      for (let suffix = 2; fs.existsSync(target); suffix++) target = `${base}-${suffix}`
      fs.renameSync(artifact, target)
      return { artifactPath: target }
    }
    const target = path.join(outDir, `${path.parse(artifact).name}-${randomUUID()}${path.extname(artifact)}`)
    // A bundle is moved, as a folder or as one `.redlog` file: a USB drive's
    // file system may have no links, and it takes the folder.
    if (input.kind === 'bundle' || fs.lstatSync(artifact).isDirectory()) fs.renameSync(artifact, target)
    else { fs.linkSync(artifact, target); fs.unlinkSync(artifact) }
    return 'apiHar' in reply ? { artifactPath: target, apiHar: reply.apiHar } : { artifactPath: target }
  } finally {
    if (timer) clearInterval(timer)
    await worker?.terminate()
    channel?.port1.close()
    if (stagedFd !== undefined) try { fs.closeSync(stagedFd) } catch { /* already closed */ }
    if (ownedStage()) fs.rmSync(stage!, { recursive: true, force: true })
  }
}
