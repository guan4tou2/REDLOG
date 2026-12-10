#!/usr/bin/env node
// The package.json the installed command-line client reads its version from
// (cli/redlog-cli.js looks beside itself when there is none one level up).
//
// It is written here rather than copied from the repository's own.
// electron-builder takes every file an `extraResources` entry names out of
// app.asar, and an app.asar with no package.json does not package: both
// install-smoke builds failed on exactly that.
//
//   node scripts/build-cli-manifest.mjs [<output dir>]    default: out/cli
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const output = path.resolve(process.argv[2] ?? path.join(root, 'out', 'cli'))
const { version } = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'))
fs.mkdirSync(output, { recursive: true })
fs.writeFileSync(path.join(output, 'package.json'), `${JSON.stringify({ name: 'redlog-cli', version, private: true }, null, 2)}\n`)
