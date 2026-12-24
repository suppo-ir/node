import type { IncomingMessage, ServerResponse } from 'node:http'
import { ToolError } from './errors.ts'
import { memoryReplayStore, type ReplayStore } from './replay.ts'
import { TOLERANCE, verifySignature } from './signature.ts'
import { ToolCall, type Tool, type ToolDefinition } from './tools.ts'

/** Suppo's calls are small; anything larger is refused unread. */
const MAX_BODY_BYTES = 1024 * 1024

export interface ToolServerOptions {
  /** The tool secret, or several when this endpoint serves more than one workspace. */
  secret: string | readonly (string | null | undefined)[]
  tools: readonly Tool<any>[]
  /** Seconds a call's timestamp may be from this server's clock (default 300). */
  tolerance?: number
  /** Refuses calls answered before; in memory by default, false to turn off. */
  replay?: ReplayStore | false
  /** Told about handler failures other than ToolError, which the assistant sees as "unavailable". */
  onError?: (error: unknown, call: ToolCall) => void
}

export interface RawRequest {
  method?: string
  headers: Headers | Record<string, string | readonly string[] | undefined>
  /** The raw body, exactly as received. */
  body: string | Uint8Array
}

export interface ToolReply {
  status: number
  headers: Record<string, string>
  body: string
}

type Next = (error?: unknown) => void

/**
 * Your tool endpoint: checks that Suppo sent the call, runs the tool it
 * names, and replies in the shape the assistant reads. All tools can share
 * one endpoint, since every call names its tool.
 */
export class ToolServer {
  readonly tools: readonly Tool<any>[]
  readonly #secrets: string[]
  readonly #tolerance: number
  readonly #replay: ReplayStore | null
  readonly #onError: ToolServerOptions['onError']
  readonly #byName = new Map<string, Tool<any>>()

  constructor(options: ToolServerOptions) {
    const secrets = typeof options.secret === 'string' ? [options.secret] : options.secret
    this.#secrets = secrets.filter((secret): secret is string => typeof secret === 'string' && secret !== '')
    if (this.#secrets.length === 0) {
      throw new TypeError("Set the tool secret (SUPPO_TOOL_SECRET) made in Suppo's tools settings.")
    }
    for (const tool of options.tools) {
      if (this.#byName.has(tool.name)) {
        throw new TypeError(`Tool [${tool.name}] is defined twice.`)
      }
      this.#byName.set(tool.name, tool)
    }
    this.tools = [...options.tools]
    this.#tolerance = options.tolerance ?? TOLERANCE
    this.#replay = options.replay === false ? null : (options.replay ?? memoryReplayStore())
    this.#onError = options.onError
  }

  /** Every tool's definition, with `endpoint` (this server's public address) where a tool has none of its own. */
  definitions(endpoint: string): ToolDefinition[] {
    return this.tools.map((tool) => tool.definition(endpoint))
  }

  /** Answers one request, from any framework. */
  async handle(request: RawRequest): Promise<ToolReply> {
    if ((request.method ?? 'POST').toUpperCase() !== 'POST') {
      return { ...json(405, { error: 'method_not_allowed', message: 'Suppo sends tool calls as POST.' }), headers: { 'Content-Type': 'application/json', Allow: 'POST' } }
    }

    let call: ToolCall
    try {
      call = await this.verify(request)
    } catch (error) {
      if (error instanceof ToolError) {
        return json(error.status, error)
      }
      throw error
    }

    return this.run(call)
  }

  /**
   * The call in a request, only when Suppo signed it and (with a replay
   * store) it was not answered before; for endpoints of your own.
   *
   * @throws ToolError 401 invalid_signature, 400 invalid_request, or 409 duplicate_call
   */
  async verify(request: RawRequest): Promise<ToolCall> {
    const valid = verifySignature({
      secrets: this.#secrets,
      timestamp: header(request.headers, 'x-suppo-timestamp'),
      signature: header(request.headers, 'x-suppo-signature'),
      body: request.body,
      tolerance: this.#tolerance,
    })
    if (!valid) {
      throw new ToolError('invalid_signature', "The request is not signed with this server's tool secret, or is too old.", 401)
    }

    let payload: unknown
    try {
      payload = JSON.parse(typeof request.body === 'string' ? request.body : Buffer.from(request.body).toString('utf8'))
    } catch {
      payload = null
    }
    if (typeof payload !== 'object' || payload === null || Array.isArray(payload)
      || typeof (payload as Record<string, unknown>).call_id !== 'string' || (payload as Record<string, unknown>).call_id === ''
      || typeof (payload as Record<string, unknown>).tool !== 'string') {
      throw new ToolError('invalid_request', 'The request is not a tool call.', 400)
    }

    const call = ToolCall.fromPayload(payload as Record<string, unknown>)
    // A copy is accepted while its timestamp is fresh: up to the tolerance on either side of now.
    if (this.#replay !== null && !(await this.#replay.remember(call.id, 2 * this.#tolerance))) {
      throw new ToolError('duplicate_call', 'This call was already answered.', 409)
    }

    return call
  }

  /** Runs the tool a verified call names. */
  async run(call: ToolCall): Promise<ToolReply> {
    const tool = this.#byName.get(call.tool)
    if (tool === undefined) {
      return json(404, { error: 'unknown_tool', message: `This server has no tool named [${call.tool}].` })
    }
    if ((tool.requiresIdentity ?? true) && call.customerId === null) {
      return json(403, ToolError.notSignedIn())
    }

    try {
      return reply(await tool.handler(call as ToolCall<never>))
    } catch (error) {
      if (error instanceof ToolError) {
        return json(error.status, error)
      }
      this.#onError?.(error, call)
      return json(500, { error: 'server_error', message: 'The tool failed.' })
    }
  }

  /**
   * A fetch-style handler, for Next.js route handlers, Hono, Bun, Deno, and
   * workers: `export const POST = server.fetch`.
   */
  fetch = async (request: Request): Promise<Response> => {
    const body = new Uint8Array(await request.arrayBuffer())
    const reply = body.byteLength > MAX_BODY_BYTES
      ? json(413, { error: 'payload_too_large', message: 'The request is too large.' })
      : await this.handle({ method: request.method, headers: request.headers, body })

    return new Response(reply.body, { status: reply.status, headers: reply.headers })
  }

  /**
   * A handler for Express, Connect, and `http.createServer()`. Mount it
   * before any body parser, or keep the raw body in `req.rawBody`.
   */
  middleware(): (req: IncomingMessage, res: ServerResponse, next?: Next) => void {
    return (req, res, next) => {
      readBody(req)
        .then((body) => (body === null
          ? json(413, { error: 'payload_too_large', message: 'The request is too large.' })
          : this.handle({ method: req.method, headers: req.headers, body })))
        .then((reply) => {
          res.writeHead(reply.status, reply.headers)
          res.end(reply.body)
        })
        .catch((error: unknown) => {
          if (next) {
            next(error)
            return
          }
          res.writeHead(500, { 'Content-Type': 'application/json' })
          res.end('{"error":"server_error","message":"The tool failed."}')
        })
    }
  }
}

export function createToolServer(options: ToolServerOptions): ToolServer {
  return new ToolServer(options)
}

/** A handler's result as the reply: objects as they are, an array as {"items": [...]}, anything else as {"result": value}. */
function reply(result: unknown): ToolReply {
  if (Array.isArray(result)) {
    return json(200, { items: result })
  }
  if (typeof result === 'object' && result !== null) {
    return json(200, result)
  }
  return json(200, { result: result ?? null })
}

function json(status: number, data: unknown): ToolReply {
  return { status, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) }
}

function header(headers: RawRequest['headers'], name: string): string | undefined {
  if (typeof (headers as Headers).get === 'function') {
    return (headers as Headers).get(name) ?? undefined
  }
  for (const [key, value] of Object.entries(headers as Record<string, string | readonly string[] | undefined>)) {
    if (key.toLowerCase() === name) {
      return typeof value === 'string' ? value : value?.[0]
    }
  }
  return undefined
}

/** The raw body: one a framework kept, or read from the stream; null when it is too large. */
async function readBody(req: IncomingMessage & { body?: unknown; rawBody?: unknown; _body?: unknown }): Promise<Uint8Array | string | null> {
  for (const kept of [req.rawBody, req.body]) {
    if (typeof kept === 'string' || kept instanceof Uint8Array) {
      return kept
    }
  }
  // body-parser marks a body it parsed with `_body`; the stream is spent then.
  if (req.readableEnded || req._body === true) {
    throw new Error("The request body was already parsed, so its signature cannot be checked. Mount Suppo's middleware before express.json(), or keep the raw body in req.rawBody.")
  }

  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    const bytes = typeof chunk === 'string' ? Buffer.from(chunk) : (chunk as Buffer)
    size += bytes.length
    if (size > MAX_BODY_BYTES) {
      return null
    }
    chunks.push(bytes)
  }
  return Buffer.concat(chunks)
}
