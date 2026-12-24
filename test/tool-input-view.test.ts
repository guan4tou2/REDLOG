import { describe, expect, it } from 'vitest'
import { toolInputText, toolInputView } from '../src/renderer/src/lib/toolInputView'

// #15: a tool call reads as what it did, not as raw JSON. Every field the
// record holds is still there, only laid out.
describe('toolInputView', () => {
  it('reads a shell tool as its command line and keeps the other fields', () => {
    expect(toolInputView('Bash', { command: 'nmap -sV 10.0.0.5', description: 'Scan the host' })).toEqual({
      summary: '$ nmap -sV 10.0.0.5',
      fields: [{ key: 'description', value: 'Scan the host' }]
    })
  })

  it('reads an argv list as the line the shell was given', () => {
    expect(toolInputView('shell', { command: ['bash', '-lc', 'id && whoami'], workdir: '/tmp' }).summary).toBe('$ id && whoami')
    expect(toolInputView('shell', { command: ['ls', '-la'] }).summary).toBe('$ ls -la')
    expect(toolInputView('exec_command', { cmd: 'curl -s https://t.example' }).summary).toBe('$ curl -s https://t.example')
  })

  it('names the file a file tool acts on and keeps edit text as text', () => {
    const view = toolInputView('Edit', { file_path: '/etc/hosts', old_string: 'a\nb', new_string: 'c' })
    expect(view.summary).toBe('Edit /etc/hosts')
    expect(view.fields).toEqual([{ key: 'old_string', value: 'a\nb' }, { key: 'new_string', value: 'c' }])
    expect(toolInputView('Read', { file_path: '/etc/passwd', offset: 10 }).fields).toEqual([{ key: 'offset', value: '10' }])
  })

  it('falls back to the tool name with every field when nothing names a subject', () => {
    expect(toolInputView('TodoWrite', { todos: [{ content: 'x' }] })).toEqual({
      summary: 'TodoWrite',
      fields: [{ key: 'todos', value: JSON.stringify([{ content: 'x' }], null, 2) }]
    })
    expect(toolInputView('apply_patch', '*** Begin Patch').summary).toBe('*** Begin Patch')
    expect(toolInputView('Bash', undefined)).toEqual({ summary: 'Bash', fields: [] })
  })

  it('copies as one block holding every field', () => {
    expect(toolInputText(toolInputView('Bash', { command: 'id', timeout: 5 }))).toBe('$ id\ntimeout: 5')
  })
})
