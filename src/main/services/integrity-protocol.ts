// Spec 073 FR-039a: the messages between main and the integrity worker.

/** What the worker is given: the project folder, whether to open the database
 *  read-only (an archived project), and an e2e-only pause before each phase. */
export type IntegrityJob = { projectDir: string; readOnly: boolean; holdMs: number }

/** Worker to main. `repair` waits for `go`: until then nothing is written, so
 *  main may still end the worker. `refused` carries the message the open fails
 *  with: a damaged database, or a repair that did not finish. `failed` is the
 *  check not running before any write (an error the worker did not expect). */
export type IntegrityReply =
  | { t: 'repair'; indexes: string[] }
  | { t: 'done'; outcome: 'sound' | 'reindexed' | 'no-database' }
  | { t: 'refused'; message: string }
  | { t: 'failed'; message: string }

/** Main to worker. */
export type IntegrityCommand = { t: 'go' }
