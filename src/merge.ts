// Lossless YAML merge built on the AST layer. Values keep their original
// spelling (0755, 1.10, 0x1F, yes), duplicate mapping pairs are retained, and
// deep trees are rendered with a bounded block depth.

import { YAMLException } from './common/exception.ts'
import { loadAst } from './load_ast.ts'
import { present, type PresenterOptions } from './ast/presenter.ts'
import { visit } from './ast/visit.ts'
import {
  type Document,
  type Node,
  type MappingNode
} from './ast/nodes.ts'
import { CORE_SCHEMA, type Schema } from './schema.ts'

type MergeConflictAction = 'preserve' | 'first' | 'last'

/** @category AST */
interface MergeOptions {
  /**
   * Schema used to resolve implicit scalar tags while parsing. Scalar text is
   * preserved either way.
   *
   * @defaultValue {@link CORE_SCHEMA}
   */
  schema?: Schema

  /**
   * How to handle two different values for the same mapping key.
   *
   * - `'preserve'` keeps both pairs, so no value is silently lost (default)
   * - `'last'` replaces the earlier value
   * - `'first'` keeps the earlier value
   * - `'error'` throws
   *
   * @defaultValue `'preserve'`
   */
  onConflict?: MergeConflictAction | 'error'

  /** Parser nesting limit. @defaultValue `1000` */
  maxDepth?: number

  /** Presenter block-depth bound. @defaultValue `128` */
  maxBlockDepth?: number

  /** Presenter indentation width. @defaultValue `2` */
  indent?: number

  /** File name used in parser error messages. */
  filename?: string
}

/** @category AST */
interface MergeConflict {
  key: string
  nextInput: number
  action: MergeConflictAction | 'error'
}

/** @category AST */
interface MergeResult {
  yaml: string
  documents: Document[]
  conflicts: MergeConflict[]
}

function scalarIdentity (node: Node): string {
  if (node.kind === 'alias') return `*${node.anchor}`
  if (node.kind === 'scalar') {
    return `s\u0000${node.tag}\u0000${node.value}`
  }

  // Complex keys are rare. Serialize them structurally without recursion so a
  // deep key cannot overflow the stack.
  const chunks: string[] = []
  const stack: Array<{ kind: 'node', node: Node } | { kind: 'text', text: string }> = [
    { kind: 'node', node }
  ]

  while (stack.length !== 0) {
    const task = stack.pop()!
    if (task.kind === 'text') {
      chunks.push(task.text)
      continue
    }

    const current = task.node
    if (current.kind === 'alias') {
      chunks.push(`*${current.anchor}`)
    } else if (current.kind === 'scalar') {
      chunks.push(`s\u0000${current.tag}\u0000${current.value}`)
    } else if (current.kind === 'sequence') {
      chunks.push('[')
      stack.push({ kind: 'text', text: ']' })
      for (let index = current.items.length - 1; index >= 0; index--) {
        stack.push({ kind: 'node', node: current.items[index] })
        if (index > 0) stack.push({ kind: 'text', text: ',' })
      }
    } else {
      chunks.push('{')
      stack.push({ kind: 'text', text: '}' })
      for (let index = current.items.length - 1; index >= 0; index--) {
        const pair = current.items[index]
        stack.push({ kind: 'node', node: pair.value })
        stack.push({ kind: 'text', text: ':' })
        stack.push({ kind: 'node', node: pair.key })
        if (index > 0) stack.push({ kind: 'text', text: ',' })
      }
    }
  }

  return chunks.join('')
}

function keyLabel (node: Node): string {
  if (node.kind === 'scalar') return node.value
  if (node.kind === 'alias') return `*${node.anchor}`
  return node.kind === 'sequence' ? '[complex sequence key]' : '[complex mapping key]'
}

function namespaceAnchors (doc: Document, prefix: string) {
  if (prefix === '') return

  visit([doc], node => {
    if (node.kind === 'alias') {
      node.anchor = prefix + node.anchor
    } else if (node.anchor !== undefined) {
      node.anchor = prefix + node.anchor
    }
  })
}

interface MappingFrame {
  target: MappingNode
  source: MappingNode
  index: Map<string, number>
  position: number
  input: number
}

function mappingIndex (node: MappingNode) {
  const index = new Map<string, number>()
  for (let position = 0; position < node.items.length; position++) {
    index.set(scalarIdentity(node.items[position].key), position)
  }
  return index
}

function mergeMappings (
  target: MappingNode,
  source: MappingNode,
  input: number,
  policy: MergeConflictAction | 'error',
  conflicts: MergeConflict[]
) {
  const stack: MappingFrame[] = [{
    target,
    source,
    index: mappingIndex(target),
    position: 0,
    input
  }]

  while (stack.length !== 0) {
    const frame = stack[stack.length - 1]

    if (frame.position >= frame.source.items.length) {
      stack.pop()
      continue
    }

    const pair = frame.source.items[frame.position++]
    const identity = scalarIdentity(pair.key)
    const existingPosition = frame.index.get(identity)

    if (existingPosition === undefined) {
      frame.index.set(identity, frame.target.items.length)
      frame.target.items.push(pair)
      continue
    }

    const existing = frame.target.items[existingPosition]

    if (existing.value.kind === 'mapping' && pair.value.kind === 'mapping') {
      stack.push({
        target: existing.value,
        source: pair.value,
        index: mappingIndex(existing.value),
        position: 0,
        input: frame.input
      })
      continue
    }

    if (scalarIdentity(existing.value) === scalarIdentity(pair.value)) continue

    const conflict: MergeConflict = {
      key: keyLabel(pair.key),
      nextInput: frame.input,
      action: policy
    }
    conflicts.push(conflict)

    if (policy === 'error') {
      throw new YAMLException(`conflicting values for mapping key "${conflict.key}"`)
    }

    if (policy === 'preserve') {
      frame.index.set(identity, frame.target.items.length)
      frame.target.items.push(pair)
    } else if (policy === 'last') {
      existing.value = pair.value
    }
  }
}

// Resolve repeated keys inside one parsed document before cross-document
// merging. This lets `onConflict: 'last' | 'first'` also repair legacy files
// whose own mapping repeats a key, while `'preserve'` still keeps every pair.
function normalizeDuplicates (
  root: Node,
  policy: MergeConflictAction | 'error',
  conflicts: MergeConflict[]
) {
  const stack: Node[] = [root]

  while (stack.length !== 0) {
    const node = stack.pop()!

    if (node.kind === 'sequence') {
      for (const item of node.items) stack.push(item)
      continue
    }

    if (node.kind !== 'mapping') continue

    const seen = new Map<string, number>()
    const kept: MappingNode['items'] = []

    for (const pair of node.items) {
      stack.push(pair.key, pair.value)

      const identity = scalarIdentity(pair.key)
      const existing = seen.get(identity)

      if (existing === undefined) {
        seen.set(identity, kept.length)
        kept.push(pair)
        continue
      }

      conflicts.push({
        key: keyLabel(pair.key),
        nextInput: -1,
        action: policy
      })

      if (policy === 'error') {
        throw new YAMLException(`conflicting values for mapping key "${keyLabel(pair.key)}"`)
      }
      if (policy === 'first') continue
      if (policy === 'last') {
        kept[existing].value = pair.value
      }
      if (policy === 'preserve') {
        seen.set(identity, kept.length)
        kept.push(pair)
      }
    }

    node.items = kept
  }
}

/**
 * Merge parsed documents. Mapping keys are deep-merged when both values are
 * mappings. By default conflicting scalar values are both retained as duplicate
 * pairs, so no value disappears silently.
 *
 * @category AST
 */
function mergeDocuments (documents: Document[], options: MergeOptions = {}): MergeResult {
  const policy = options.onConflict ?? 'preserve'
  const conflicts: MergeConflict[] = []
  let root: Node | null = null

  for (let input = 0; input < documents.length; input++) {
    const contents = documents[input].contents
    if (contents === null) continue

    normalizeDuplicates(contents, policy, conflicts)

    if (root === null) {
      root = contents
      continue
    }

    if (root.kind === 'mapping' && contents.kind === 'mapping') {
      mergeMappings(root, contents, input, policy, conflicts)
      continue
    }

    if (scalarIdentity(root) === scalarIdentity(contents)) continue

    conflicts.push({ key: '[document root]', nextInput: input, action: policy })

    if (policy === 'error') {
      throw new YAMLException('cannot merge documents with different non-mapping roots')
    }
    if (policy === 'last' || policy === 'preserve') root = contents
  }

  const mergedDocuments = [{ contents: root, directives: [] }]
  const schema = options.schema ?? CORE_SCHEMA
  const presenterOptions: PresenterOptions = { schema }
  if (options.maxBlockDepth !== undefined) presenterOptions.maxBlockDepth = options.maxBlockDepth
  if (options.indent !== undefined) presenterOptions.indent = options.indent

  return {
    yaml: present(mergedDocuments, presenterOptions),
    documents: mergedDocuments,
    conflicts
  }
}

/**
 * Merge YAML sources without converting scalars to JavaScript values.
 *
 * @category AST
 */
function mergeYamlWithReport (
  inputs: string | readonly string[],
  options: MergeOptions = {}
): MergeResult {
  const list = typeof inputs === 'string' ? [inputs] : inputs
  const schema = options.schema ?? CORE_SCHEMA
  const documents: Document[] = []

  for (let input = 0; input < list.length; input++) {
    const parsed = loadAst(list[input], {
      schema,
      maxDepth: options.maxDepth,
      filename: options.filename
    })

    for (const doc of parsed) {
      namespaceAnchors(doc, input === 0 ? '' : `in${input}_`)
      documents.push(doc)
    }
  }

  return mergeDocuments(documents, { ...options, schema })
}

/**
 * Merge YAML sources and return the merged text.
 *
 * @category AST
 */
function mergeYaml (inputs: string | readonly string[], options: MergeOptions = {}) {
  return mergeYamlWithReport(inputs, options).yaml
}

export {
  mergeYaml,
  mergeYamlWithReport,
  mergeDocuments,
  type MergeOptions,
  type MergeConflict,
  type MergeConflictAction,
  type MergeResult
}
