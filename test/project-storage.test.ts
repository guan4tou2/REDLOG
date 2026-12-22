import { describe, expect, it, vi } from 'vitest'
import { availableProjectBytes } from '../src/main/project-storage'

const read = vi.hoisted(() => vi.fn())
vi.mock('node:fs/promises', () => ({ statfs: read }))

describe('project storage headroom', () => {
  it('uses blocks available to a normal user and never creates a directory on first run', async () => {
    read.mockRejectedValueOnce(Object.assign(new Error(), { code: 'ENOENT' }))
      .mockResolvedValueOnce({ bsize: 4096, bavail: 10, bfree: 40 })
    expect(await availableProjectBytes('/demo/projects')).toBe(40960)
    expect(read).toHaveBeenLastCalledWith('/demo')
  })

  it('distinguishes a full volume from unavailable readings', async () => {
    read.mockResolvedValueOnce({ bsize: 512, bavail: 0 })
    expect(await availableProjectBytes('/demo')).toBe(0)
    read.mockRejectedValueOnce(Object.assign(new Error(), { code: 'EACCES' }))
    expect(await availableProjectBytes('/demo')).toBeNull()
    read.mockResolvedValueOnce({ bsize: 512, bavail: -1 })
    expect(await availableProjectBytes('/demo')).toBeNull()
  })
})
