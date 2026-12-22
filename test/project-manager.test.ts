import { describe, it, expect, beforeEach, afterAll, vi } from 'vitest'
import fs from 'fs'
import path from 'path'
import os from 'os'

// project-manager computes PROJECTS_DIR and INDEX_PATH from os.homedir() at
// import time. We must set tmpHome BEFORE the module is imported so the
// module-level constants pick up the redirected home. vi.mock is hoisted but
// its factory is lazy — called when 'os' is first required — so the top-level
// assignment below runs before the factory fires.

const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-pm-'))

vi.mock('os', async (importOriginal) => {
  const actual = await importOriginal<typeof import('os')>()
  return {
    ...actual,
    default: { ...actual, homedir: () => tmpHome },
    homedir: () => tmpHome,
  }
})

// Import after mock is set up — module-level constants capture tmpHome
const pm = await import('../src/core/project-manager')
const redlogDir = path.join(tmpHome, '.redlog')
const indexPath = path.join(redlogDir, 'projects.json')
const backupPath = `${indexPath}.bak`

describe('project-manager', () => {
  it('never splits a surrogate pair at the project name limit', () => {
    const prefix = 'A'.repeat(pm.PROJECT_NAME_MAX - 1)
    expect(pm.cleanProjectName(prefix + '𠮷')).toBe(prefix)
    expect(pm.cleanProjectName(prefix + '春季')).toBe(prefix + '春')
  })
  beforeEach(() => {
    fs.rmSync(redlogDir, { recursive: true, force: true })
  })

  afterAll(() => {
    try { fs.rmSync(tmpHome, { recursive: true, force: true }) } catch { /* */ }
  })

  describe('createProject', () => {
    it('creates a project with the expected structure', () => {
      const project = pm.createProject('Test Engagement')

      expect(project.name).toBe('Test Engagement')
      expect(project.id).toMatch(/^test-engagement-[a-z0-9]+$/)
      expect(project.createdAt).toBeGreaterThan(0)
      expect(project.lastOpened).toBe(project.createdAt)

      // Directory exists on disk
      expect(fs.existsSync(project.path)).toBe(true)
      // Screenshots subdirectory exists
      expect(fs.existsSync(path.join(project.path, 'screenshots'))).toBe(true)
    })

    it('sanitizes the name for the id (special chars, length)', () => {
      const project = pm.createProject('My $uper!! Project -- v2.0')
      // Non-alphanumeric sequences become dashes, truncated to 30 chars
      expect(project.id).toMatch(/^my-uper-project-v2-0/)
      expect(project.id.split('-').slice(0, -1).join('-').length).toBeLessThanOrEqual(30)
    })

    it('persists to the index file', () => {
      pm.createProject('Alpha')
      pm.createProject('Beta')

      expect(fs.existsSync(indexPath)).toBe(true)

      const index = JSON.parse(fs.readFileSync(indexPath, 'utf-8'))
      expect(index.recent).toHaveLength(2)
    })

    it('keeps the previous index and removes the empty folder if the index write fails', () => {
      const original = pm.createProject('Original')
      const originalIndex = fs.readFileSync(indexPath)
      const rename = vi.spyOn(fs, 'renameSync').mockImplementationOnce(() => { throw new Error('write failed') })
      try {
        expect(() => pm.createProject('New')).toThrow('write failed')
      } finally { rename.mockRestore() }
      expect(fs.readFileSync(indexPath)).toEqual(originalIndex)
      expect(fs.readFileSync(backupPath)).toEqual(originalIndex)
      expect(fs.readdirSync(pm.projectsRoot())).toEqual([original.id])
    })
  })

  describe('project index recovery', () => {
    it('leaves a damaged index and project folder alone until an explicit restore', () => {
      const original = pm.createProject('Original')
      const damaged = Buffer.from([0xff, 0x7b])
      fs.writeFileSync(indexPath, damaged)

      expect(() => pm.listProjects()).toThrow('Project index is invalid')
      expect(() => pm.renameProject(original.id, 'Changed')).toThrow('Project index is invalid')
      expect(() => pm.deleteProject(original.id)).toThrow('Project index is invalid')
      expect(() => pm.createProject('New')).toThrow('Project index is invalid')
      expect(fs.readFileSync(indexPath)).toEqual(damaged)
      expect(fs.readdirSync(pm.projectsRoot())).toEqual([original.id])

      expect(pm.canRestoreProjectIndex()).toBe(true)
      expect(fs.readFileSync(indexPath)).toEqual(damaged)
      expect(pm.restoreProjectIndex()).toBe(true)
      expect(pm.listProjectEntries()).toEqual([original])
      expect(pm.restoreProjectIndex()).toBe(false)
      const preserved = fs.readdirSync(redlogDir).find((name) => name.startsWith('projects.json.damaged-'))!
      expect(fs.readFileSync(path.join(redlogDir, preserved))).toEqual(damaged)
    })

    it('recognises a missing index with existing projects as a recoverable error', () => {
      const original = pm.createProject('Original')
      fs.unlinkSync(indexPath)
      expect(() => pm.listProjects()).toThrow('Project index does not list')
      expect(() => pm.createProject('New')).toThrow('Project index does not list')
      expect(fs.existsSync(indexPath)).toBe(false)
      expect(pm.restoreProjectIndex()).toBe(true)
      expect(pm.listProjectEntries()).toEqual([original])
    })

    it('does not restore a backup that omits a project on disk', () => {
      pm.createProject('Older')
      const oldBackup = fs.readFileSync(backupPath)
      pm.createProject('Newer')
      const invalid = '{"recent":[]}'
      fs.writeFileSync(indexPath, invalid)
      fs.writeFileSync(backupPath, oldBackup)

      expect(pm.canRestoreProjectIndex()).toBe(false)
      expect(pm.restoreProjectIndex()).toBe(false)
      expect(fs.readFileSync(indexPath, 'utf-8')).toBe(invalid)
    })

    it('drops removed project folders from an old backup', () => {
      const kept = pm.createProject('Kept')
      const deleted = pm.createProject('Deleted')
      const oldBackup = fs.readFileSync(backupPath)
      expect(pm.deleteProject(deleted.id)).toBe(true)
      fs.writeFileSync(backupPath, oldBackup)
      fs.writeFileSync(indexPath, '{')

      expect(pm.restoreProjectIndex()).toBe(true)
      expect(pm.listProjectEntries()).toEqual([kept])
      expect(JSON.parse(fs.readFileSync(indexPath, 'utf-8')).recent).toEqual([kept])
      expect(fs.existsSync(deleted.path)).toBe(false)
    })

    it('does not offer a backup whose projects are all unavailable', () => {
      const project = pm.createProject('Moved')
      fs.renameSync(project.path, path.join(tmpHome, project.id))
      fs.writeFileSync(indexPath, '{')

      expect(pm.canRestoreProjectIndex()).toBe(false)
      expect(pm.restoreProjectIndex()).toBe(false)
      expect(fs.readFileSync(indexPath, 'utf-8')).toBe('{')
    })

    it('rejects invalid metadata even in a parseable index or backup', () => {
      const p = pm.createProject('Original')
      const malformed = [
        { recent: [p, p] },
        { recent: [{ ...p, lastOpened: 'yesterday' }] },
        { recent: [{ ...p, path: tmpHome }] }
      ]
      for (const index of malformed) {
        const text = JSON.stringify(index)
        fs.writeFileSync(indexPath, text)
        fs.writeFileSync(backupPath, text)
        expect(() => pm.listProjects()).toThrow('Project index is invalid')
        expect(pm.canRestoreProjectIndex()).toBe(false)
        expect(pm.restoreProjectIndex()).toBe(false)
      }
    })
  })

  describe('listProjects', () => {
    it('returns an empty list when no projects exist', () => {
      expect(pm.listProjects()).toEqual([])
    })

    it('lists projects sorted by lastOpened (newest first)', () => {
      const a = pm.createProject('Alpha')
      const b = pm.createProject('Beta')
      // Beta was created last, so it should come first
      const list = pm.listProjects()
      expect(list[0].id).toBe(b.id)
      expect(list[1].id).toBe(a.id)
    })

    it('filters out projects whose directory no longer exists', () => {
      const project = pm.createProject('Ephemeral')
      fs.rmSync(project.path, { recursive: true, force: true })

      const list = pm.listProjects()
      expect(list).toHaveLength(0)
    })

    it('omits size if a file could not be measured', () => {
      const project = pm.createProject('Partial size')
      fs.writeFileSync(path.join(project.path, 'sample.txt'), 'example')
      const lstat = vi.spyOn(fs, 'lstatSync').mockImplementationOnce(() => { throw new Error('read failed') })
      try {
        expect(pm.listProjects()).toEqual([{ ...project, dbSize: undefined }])
      } finally { lstat.mockRestore() }
    })
  })

  describe('openProject', () => {
    it('bumps lastOpened and moves the project to the front', () => {
      const a = pm.createProject('Alpha')
      const b = pm.createProject('Beta')

      // Beta is at index 0 since it was created last.
      // Open Alpha to promote it.
      const opened = pm.openProject(a.id)
      expect(opened).not.toBeNull()
      expect(opened!.id).toBe(a.id)
      expect(opened!.lastOpened).toBeGreaterThanOrEqual(a.lastOpened)

      const list = pm.listProjects()
      expect(list[0].id).toBe(a.id)
    })

    it('returns null for a non-existent project id', () => {
      expect(pm.openProject('no-such-id')).toBeNull()
    })

    it('returns null when the directory was deleted', () => {
      const project = pm.createProject('Gone')
      fs.rmSync(project.path, { recursive: true, force: true })

      expect(pm.openProject(project.id)).toBeNull()
    })
  })

  describe('renameProject', () => {
    it('changes the display name but keeps the id and path stable', () => {
      const project = pm.createProject('Original')
      const originalPath = project.path
      const originalId = project.id

      const renamed = pm.renameProject(project.id, 'Renamed')

      expect(renamed).not.toBeNull()
      expect(renamed!.name).toBe('Renamed')
      expect(renamed!.id).toBe(originalId)
      expect(renamed!.path).toBe(originalPath)
    })

    it('trims and truncates the name to 120 chars', () => {
      const project = pm.createProject('Short')
      const longName = 'A'.repeat(200)

      const renamed = pm.renameProject(project.id, `  ${longName}  `)
      expect(renamed!.name).toHaveLength(120)
    })

    it('returns null for an empty name (after trim)', () => {
      const project = pm.createProject('Valid')
      expect(pm.renameProject(project.id, '   ')).toBeNull()
    })

    it('returns null for a non-existent project id', () => {
      expect(pm.renameProject('no-such-id', 'Whatever')).toBeNull()
    })
  })

  describe('deleteProject', () => {
    it('removes the project from the index and deletes the directory', () => {
      const project = pm.createProject('Doomed')
      const projPath = project.path
      expect(fs.existsSync(projPath)).toBe(true)

      const result = pm.deleteProject(project.id)
      expect(result).toBe(true)
      expect(fs.existsSync(projPath)).toBe(false)

      const list = pm.listProjects()
      expect(list.find(p => p.id === project.id)).toBeUndefined()
    })

    it('returns false for a non-existent project id', () => {
      expect(pm.deleteProject('no-such-id')).toBe(false)
    })

    it('keeps the index entry when the directory cannot be removed', () => {
      const project = pm.createProject('Locked')
      const spy = vi.spyOn(fs, 'rmSync').mockImplementation(() => { throw new Error('EBUSY: resource busy or locked') })
      try {
        expect(() => pm.deleteProject(project.id)).toThrow(/EBUSY/)
      } finally {
        spy.mockRestore()
      }
      // Still listed, so it can be deleted again — not gone from the list
      // while its folder stays on disk.
      expect(pm.listProjects().find(p => p.id === project.id)).toBeDefined()
      expect(fs.existsSync(project.path)).toBe(true)
      expect(pm.deleteProject(project.id)).toBe(true)
      expect(fs.existsSync(project.path)).toBe(false)
    })

    it('succeeds even if the directory was already removed', () => {
      const project = pm.createProject('AlreadyGone')
      fs.rmSync(project.path, { recursive: true, force: true })

      const result = pm.deleteProject(project.id)
      expect(result).toBe(true)
    })
  })

  describe('getProjectDir', () => {
    it('ensures the project directory and screenshots subdirectory exist', () => {
      const project = pm.createProject('DirTest')
      // Remove the screenshots dir to verify getProjectDir recreates it
      fs.rmSync(path.join(project.path, 'screenshots'), { recursive: true, force: true })

      const dir = pm.getProjectDir(project)
      expect(dir).toBe(project.path)
      expect(fs.existsSync(path.join(dir, 'screenshots'))).toBe(true)
    })
  })
})
