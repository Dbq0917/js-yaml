import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { load, loadAll, YAMLException } from 'js-yaml'

describe('core/units/load-stream', () => {
  it('keeps empty documents and counts every document in a stream', () => {
    const source = [
      '---\nid: 1\n',
      '---\n...\n',
      '---\nid: 2\n',
      '---\n# an explicit empty document\n...\n',
      '--- tail\n'
    ].join('')
    const expected = [{ id: 1 }, null, { id: 2 }, null, 'tail']

    assert.deepEqual(loadAll(source), expected)

    const seen = []
    loadAll(source, document => seen.push(document))
    assert.deepEqual(seen, expected)
  })

  it('reads standalone and streamed documents the same way', () => {
    const documents = [
      '--- scalar\n',
      '---\nflow: [1, 2]\n',
      '---\n...\n',
      '---\ntext: |\n  ---\n  ...\n  still text\n',
      '---\n? key\n: value\n'
    ]
    const streamed = loadAll(documents.join(''))

    for (let index = 0; index < documents.length; index++) {
      assert.deepEqual(streamed[index], load(documents[index]))
    }
  })

  it('does not treat document markers inside block scalars as separators', () => {
    const source = '---\ntext: |\n  ---\n  ...\n  still text\n---\nnext: true\n'

    assert.deepEqual(loadAll(source), [
      { text: '---\n...\nstill text\n' },
      { next: true }
    ])
  })

  it('delivers a document before parsing the rest of the stream', () => {
    const seen = []

    assert.throws(() => {
      loadAll('---\na: 1\n---\n: [bad', document => seen.push(document))
    }, YAMLException)
    assert.deepEqual(seen, [{ a: 1 }])
  })

  it('counts 1200 documents, including the empty ones', () => {
    const count = 1200
    let source = ''
    const expected = []

    for (let index = 0; index < count; index++) {
      if (index % 2 === 0) {
        source += `---\nid: ${index}\n`
        expected.push({ id: index })
      } else {
        source += '---\n...\n'
        expected.push(null)
      }
    }

    const documents = loadAll(source)
    const seen = []
    loadAll(source, document => seen.push(document))

    assert.equal(documents.length, count)
    assert.equal(seen.length, count)
    assert.deepEqual(seen, expected)
  })
})
