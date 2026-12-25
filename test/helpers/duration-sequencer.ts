import path from 'node:path'
import { BaseSequencer, type TestSpecification } from 'vitest/node'
import { planShards, readTimings } from '../../scripts/shard-plan.mjs'

const relative = (root: string, moduleId: string): string =>
  path.relative(root, moduleId).split(path.sep).join('/')

/**
 * `--shard=n/m` by measured duration (scripts/shard-plan.mjs) instead of by a
 * hash of the path. Without `--shard` it is Vitest's own sequencer, except that
 * a file with no cached result is ordered by its recorded duration rather than
 * by its size in bytes — which is every file in CI, where there is no cache.
 */
export class DurationSequencer extends BaseSequencer {
  override async shard(files: TestSpecification[]): Promise<TestSpecification[]> {
    const { root, shard } = this.ctx.config
    if (!shard) return files
    const byPath = new Map<string, TestSpecification[]>()
    for (const spec of files) {
      const key = relative(root, spec.moduleId)
      byPath.set(key, [...(byPath.get(key) ?? []), spec])
    }
    const plan = planShards([...byPath.keys()], shard.count, readTimings())
    return plan[shard.index - 1].flatMap((f) => byPath.get(f) ?? [])
  }

  override async sort(files: TestSpecification[]): Promise<TestSpecification[]> {
    const cache = this.ctx.cache
    if (files.every((spec) => cache.getTestSpecificationResult(spec))) return super.sort(files)
    // Longest first, so a slow file does not start last and become the tail.
    const { durations, defaultMs } = readTimings()
    const root = this.ctx.config.root
    const ms = (spec: TestSpecification): number =>
      cache.getTestSpecificationResult(spec)?.duration ?? durations[relative(root, spec.moduleId)] ?? defaultMs
    return [...files].sort((a, b) => ms(b) - ms(a) || (a.moduleId < b.moduleId ? -1 : a.moduleId > b.moduleId ? 1 : 0))
  }
}
