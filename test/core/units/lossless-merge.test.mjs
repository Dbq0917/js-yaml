import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
  CORE_SCHEMA,
  YAML11_SCHEMA,
  YAMLException,
  dump,
  load,
  loadAst,
  mergeYaml,
  mergeYamlWithReport,
  present
} from 'js-yaml'

function walkMapping (value, depth) {
  let current = value
  for (let index = 0; index < depth; index++) current = current[`level${index}`]
  return current
}

describe('lossless merge', () => {
  it('keeps legacy scalar spellings through an AST round-trip', () => {
    const source = [
      'permissions: 0755',
      'timeout: 1.10',
      'mask: 0x1F',
      'enabled: yes',
      'version: 1.10.3',
      'host: api.internal',
      'replicas: 3',
      'ratio: 1.0',
      ''
    ].join('\n')

    const documents = loadAst(source, { schema: YAML11_SCHEMA })

    assert.equal(present(documents, { schema: YAML11_SCHEMA }), source)
    assert.equal(mergeYaml([source], { schema: YAML11_SCHEMA }), source)
  })

  it('matches all eight parameters across two merged sources', () => {
    const first = [
      'permissions: 0755',
      'timeout: 1.10',
      'mask: 0x1F',
      'enabled: yes',
      ''
    ].join('\n')
    const second = [
      'version: 1.10.3',
      'host: api.internal',
      'replicas: 3',
      'ratio: 1.0',
      ''
    ].join('\n')

    const merged = mergeYaml([first, second], { schema: YAML11_SCHEMA })

    assert.equal(
      merged,
      first + second
    )
  })

  it('keeps both values when the same key appears in two sources', () => {
    const result = mergeYamlWithReport(['a: 2\n', 'a: 5\n'])
    const documents = loadAst(result.yaml, { schema: CORE_SCHEMA })

    assert.equal(documents[0].contents.kind, 'mapping')
    const pairs = documents[0].contents.items.filter(pair => pair.key.value === 'a')

    assert.deepEqual(pairs.map(pair => pair.value.value), ['2', '5'])
    assert.equal(result.conflicts.length, 1)
    assert.equal(result.conflicts[0].key, 'a')
  })

  it('deep-merges mapping values without dropping sibling keys', () => {
    const merged = mergeYaml([
      'service:\n  retries: 2\n  timeout: 1.10\n',
      'service:\n  timeout: 2.20\n  host: api.internal\n'
    ])

    assert.equal(
      merged,
      'service:\n  retries: 2\n  timeout: 1.10\n  timeout: 2.20\n  host: api.internal\n'
    )
  })

  it('reads back a 120-level merged document unchanged', () => {
    let source = ''
    for (let index = 0; index < 120; index++) {
      source += `${'  '.repeat(index)}level${index}:\n`
    }
    source += `${'  '.repeat(120)}value: kept\n`

    const merged = mergeYaml([source])
    const loaded = load(merged)

    assert.deepEqual(walkMapping(loaded, 120), { value: 'kept' })
  })

  it('keeps 2000-level output below 300 KB and does not overflow at 2500', () => {
    for (const depth of [2000, 2500]) {
      let value = 'leaf'
      for (let index = 0; index < depth; index++) value = [value]

      const output = dump(value)

      assert.ok(output.length <= 300 * 1024, `depth ${depth} produced ${output.length} bytes`)
      assert.throws(
        () => load(output, { maxDepth: 1500 }),
        error => error instanceof YAMLException && !(error instanceof RangeError)
      )
    }
  })
})

describe('duplicate key policies', () => {
  it('makes last/first handling observable instead of silent', () => {
    const seen = []
    const options = {
      duplicateKeys: 'last',
      onDuplicateKey: info => seen.push([info.key, info.firstValue, info.nextValue])
    }

    assert.deepEqual(load('a: 2\na: 5\n', options), { a: 5 })
    assert.deepEqual(seen, [['a', 2, 5]])
    assert.deepEqual(load('a: 2\na: 5\n', { duplicateKeys: 'first' }), { a: 2 })
    assert.throws(() => load('a: 2\na: 5\n'), /duplicated mapping key/)
  })

  it('accepts twelve legacy files without rejecting a whole file', () => {
    const conflicts = []
    let loaded = 0

    for (let index = 0; index < 12; index++) {
      const source = [
        `service_${index}:`,
        '  permissions: 0755',
        '  timeout: 1.10',
        '  mask: 0x1F',
        '  enabled: yes',
        `  version: ${index}.10`,
        ''
      ].join('\n') + `service_${index}:\n  version: ${index}.11\n`

      const value = load(source, {
        schema: YAML11_SCHEMA,
        duplicateKeys: 'last',
        onDuplicateKey: info => conflicts.push(info.key)
      })

      assert.equal(value[`service_${index}`].version, Number(`${index}.11`))
      loaded++
    }

    assert.equal(loaded, 12)
    assert.equal(conflicts.length, 12)
  })

  it('can repair twelve legacy files into strict-loadable merged output', () => {
    const files = []

    for (let index = 0; index < 12; index++) {
      files.push([
        `service_${index}:`,
        '  permissions: 0755',
        '  timeout: 1.10',
        `  version: ${index}.10`,
        `service_${index}:`,
        `  version: ${index}.11`,
        ''
      ].join('\n'))
    }

    const result = mergeYamlWithReport(files, {
      schema: YAML11_SCHEMA,
      onConflict: 'last'
    })
    const loaded = load(result.yaml, { schema: YAML11_SCHEMA })

    assert.equal(result.conflicts.length, 12)
    assert.equal(Object.keys(loaded).length, 12)
    assert.equal(loaded.service_11.version, 11.11)
  })
})
