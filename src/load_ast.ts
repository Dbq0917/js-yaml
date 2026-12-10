// Lossless loading: parser events → AST, without constructing JavaScript
// objects. The returned tree keeps scalar source styles, tags, anchors and
// duplicate mapping pairs, so it can be edited and presented again faithfully.

import {
  parseEvents,
  DEFAULT_PARSER_OPTIONS,
  type ParserOptions
} from './parser/parser.ts'
import { eventsToAst } from './ast/from_events.ts'
import { type Document } from './ast/nodes.ts'
import { CORE_SCHEMA, type Schema } from './schema.ts'

/** @category AST */
interface LoadAstOptions extends ParserOptions {
  /**
   * Schema used to resolve implicit scalar tags. The original scalar text and
   * style are retained regardless of the resolved tag.
   *
   * @defaultValue {@link CORE_SCHEMA}
   */
  schema?: Schema
}

const DEFAULT_LOAD_AST_OPTIONS: Required<LoadAstOptions> = {
  filename: '',
  schema: CORE_SCHEMA,
  maxDepth: DEFAULT_PARSER_OPTIONS.maxDepth
}

function loadAst (input: string, options: LoadAstOptions = {}): Document[] {
  const source = String(input)
  const filename = options.filename ?? DEFAULT_LOAD_AST_OPTIONS.filename
  const maxDepth = options.maxDepth ?? DEFAULT_LOAD_AST_OPTIONS.maxDepth
  const schema = options.schema ?? DEFAULT_LOAD_AST_OPTIONS.schema

  const events = parseEvents(source, {
    filename,
    maxDepth
  })

  return eventsToAst(events, { source, schema, consumeEvents: true })
}

/**
 * Same as {@link loadAst}, but keeps every document in a multi-document
 * stream.
 *
 * @category AST
 */
function loadAllAst (input: string, options: LoadAstOptions = {}): Document[] {
  return loadAst(input, options)
}

export {
  loadAst,
  loadAllAst,
  type LoadAstOptions
}
