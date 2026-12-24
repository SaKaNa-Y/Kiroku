import { execFileSync } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { arch, execPath, platform } from 'node:process'
import addon from 'node-addon-api'

if (platform !== 'darwin') throw new Error('The desktop reader requires macOS.')

const output = resolve(import.meta.dirname, '../out/native')
mkdirSync(output, { recursive: true })
execFileSync(
  '/usr/bin/clang++',
  [
    '-std=c++17',
    '-O2',
    '-Wall',
    '-Wextra',
    '-Werror',
    '-DNAPI_VERSION=8',
    '-arch',
    arch === 'x64' ? 'x86_64' : arch,
    '-bundle',
    '-undefined',
    'dynamic_lookup',
    '-I',
    resolve(dirname(execPath), '../include/node'),
    '-I',
    addon.include_dir,
    resolve(import.meta.dirname, 'source.cc'),
    '-o',
    resolve(output, 'source.node'),
  ],
  { stdio: 'inherit' },
)
