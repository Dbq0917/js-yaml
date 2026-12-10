// Depth-first AST traversal. Mirrors the `kind` walk of the presenter and the
// `from_*` builders, but stays read-oriented: nodes are plain objects, so a
// visitor mutates them in place. Control signals let it prune or stop the walk.

import {
  type Node,
  type Document
} from './nodes.ts'

// Returned by a visitor to control the walk; anything else (incl. `undefined`)
// descends as usual.
/**
 * Return from a visitor to stop the whole traversal.
 *
 * @category AST
 */
const VISIT_BREAK = Symbol('visit:break')

/**
 * Return from a visitor to skip the current node's children.
 *
 * @category AST
 */
const VISIT_SKIP = Symbol('visit:skip')

/** @inline */
type VisitControl = typeof VISIT_BREAK | typeof VISIT_SKIP | undefined | void

/**
 * Traversal-derived position of the current node. Kept off the node itself: a
 * node may sit in several places (alias/dedup reuse), so depth/role belong to
 * the walk, not the node. {@link VisitContext.parent} `kind` +
 * {@link VisitContext.isKey} pin the exact slot.
 *
 * @category AST
 */
interface VisitContext {
  /** 0 = document content root */
  depth: number

  /** Enclosing sequence/mapping, null at the root */
  parent: Node | null

  /** Node sits in a mapping key position */
  isKey: boolean
}

/** @category AST */
type Visitor = (node: Node, ctx: VisitContext) => VisitControl

/**
 * Walk every node in the documents, calling {@link Visitor} once per
 * node (pre-order).
 *
 * @category AST
 */
function visit (documents: Document[], visitor: Visitor): void {
  // Explicit stack: deeply nested documents must not exhaust the call stack.
  const stack: Array<{ node: Node, ctx: VisitContext }> = []

  for (let index = documents.length - 1; index >= 0; index--) {
    const contents = documents[index].contents
    if (contents) stack.push({ node: contents, ctx: { depth: 0, parent: null, isKey: false } })
  }

  while (stack.length !== 0) {
    const { node, ctx } = stack.pop()!
    const control = visitor(node, ctx)
    if (control === VISIT_BREAK) return
    if (control === VISIT_SKIP) continue

    const depth = ctx.depth + 1

    if (node.kind === 'sequence') {
      for (let index = node.items.length - 1; index >= 0; index--) {
        stack.push({ node: node.items[index], ctx: { depth, parent: node, isKey: false } })
      }
    } else if (node.kind === 'mapping') {
      for (let index = node.items.length - 1; index >= 0; index--) {
        const { key, value } = node.items[index]
        stack.push({ node: value, ctx: { depth, parent: node, isKey: false } })
        stack.push({ node: key, ctx: { depth, parent: node, isKey: true } })
      }
    }
  }
}

export {
  visit,
  VISIT_BREAK,
  VISIT_SKIP,
  type Visitor,
  type VisitContext
}
