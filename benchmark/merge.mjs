#!/usr/bin/env node
/* eslint no-console:0 */

// Reproducible checks for the lossless-merge/deep-document work. Run after a
// build with `npm run benchmark:merge`. Each measurement runs in a fresh
// process so one scenario's heap high-water mark cannot distort another's RSS.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const SCENARIO = process.env.JSYAML_MERGE_SCENARIO || ''
const INPUT = process.env.JSYAML_MERGE_INPUT || ''

function deepValue (depth) {
  let value = 'leaf'
  for (let index = 0; index < depth; index++) value = [value]
  return value
}

if (SCENARIO !== '') {
  const jsYaml = await import('../dist/js-yaml.mjs')
  const source = INPUT === '' ? '' : fs.readFileSync(INPUT, 'utf8')

  if (global.gc) global.gc()
  const result = {}

  if (SCENARIO === 'load') {
    const started = performance.now()
    result.services = Object.keys(jsYaml.load(source)).length
    result.ms = performance.now() - started
  } else if (SCENARIO === 'merge') {
    const started = performance.now()
    result.bytes = jsYaml.mergeYaml([source]).length
    result.ms = performance.now() - started
  } else if (SCENARIO === 'deep') {
    result.depth2000Bytes = jsYaml.dump(deepValue(2000)).length
    result.depth2500Bytes = jsYaml.dump(deepValue(2500)).length
    result.ms = 0
  }

  result.inputBytes = source.length
  result.maxRss = process.resourceUsage().maxRSS * 1024
  console.log(JSON.stringify(result))
  process.exit(0)
}

const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'js-yaml-merge-'))
const input = path.join(directory, 'large.yaml')
const output = fs.openSync(input, 'w')

for (let service = 0; service < 50; service++) {
  let chunk = `service_${service}:\n`
  chunk += '  permissions: 0755\n'
  chunk += '  timeout: 1.10\n'
  chunk += '  mask: 0x1F\n'
  chunk += '  enabled: yes\n'
  chunk += `  version: ${service}.10\n`

  for (let key = 0; key < 1800; key++) {
    chunk += `  KEY_${key}: value-${service}-${key}-${'x'.repeat(20)}\n`
  }

  fs.writeSync(output, chunk)
}
fs.closeSync(output)

function run (scenario) {
  const result = spawnSync(process.execPath, [fileURLToPath(import.meta.url)], {
    env: {
      ...process.env,
      JSYAML_MERGE_SCENARIO: scenario,
      JSYAML_MERGE_INPUT: input
    },
    encoding: 'utf8'
  })

  if (result.status !== 0) {
    throw new Error(result.stderr || `scenario ${scenario} failed`)
  }

  return JSON.parse(result.stdout.trim())
}

try {
  const loaded = run('load')
  const merged = run('merge')
  const deep = run('deep')

  console.log(JSON.stringify({
    inputBytes: loaded.inputBytes,
    services: loaded.services,
    loadMs: Number(loaded.ms.toFixed(1)),
    loadPeakRss: loaded.maxRss,
    mergeMs: Number(merged.ms.toFixed(1)),
    mergedBytes: merged.bytes,
    depth2000Bytes: deep.depth2000Bytes,
    depth2500Bytes: deep.depth2500Bytes
  }, null, 2))

  const failures = []
  if (loaded.ms > 400) failures.push(`load took ${loaded.ms.toFixed(1)} ms (limit 400)`)
  if (merged.ms > 400) failures.push(`merge took ${merged.ms.toFixed(1)} ms (limit 400)`)
  if (deep.depth2000Bytes > 300 * 1024) failures.push(`2000-level output is ${deep.depth2000Bytes} bytes`)
  if (deep.depth2500Bytes > 300 * 1024) failures.push(`2500-level output is ${deep.depth2500Bytes} bytes`)
  if (loaded.maxRss > 150 * 1024 * 1024) {
    failures.push(`load peak RSS is ${(loaded.maxRss / 1024 / 1024).toFixed(1)} MiB (limit 150)`)
  }

  if (failures.length !== 0) {
    console.error('\nFAILED:\n- ' + failures.join('\n- '))
    process.exitCode = 1
  }
} finally {
  fs.rmSync(directory, { recursive: true, force: true })
}
