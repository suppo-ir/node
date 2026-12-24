import { ToolError } from './errors.ts'

interface ParameterBase {
  /** For the model: what to put here. */
  description?: string
  required?: boolean
}

export interface StringParameter extends ParameterBase {
  type: 'string'
  enum?: readonly string[]
  maxLength?: number
}

export interface NumberParameter extends ParameterBase {
  type: 'integer' | 'number'
  minimum?: number
  maximum?: number
}

export interface BooleanParameter extends ParameterBase {
  type: 'boolean'
}

/** What the assistant takes from the conversation and sends with the call. */
export type Parameter = StringParameter | NumberParameter | BooleanParameter

export type Parameters = Record<string, Parameter>

type ValueOf<P extends Parameter> = P extends { enum: readonly (infer E)[] }
  ? E
  : P extends { type: 'string' }
    ? string
    : P extends { type: 'boolean' }
      ? boolean
      : number

type Simplify<T> = { [K in keyof T]: T[K] } & {}

/** The arguments a tool receives, typed from its parameters. */
export type ArgumentsOf<Ps extends Parameters> = Simplify<
  { [K in keyof Ps as Ps[K] extends { required: true } ? K : never]: ValueOf<Ps[K]> } & {
    [K in keyof Ps as Ps[K] extends { required: true } ? never : K]?: ValueOf<Ps[K]>
  }
>

/**
 * One call from Suppo, after its signature was checked. Only `customerId`
 * says whose data to read; the arguments come from the conversation and
 * must be checked against that user.
 */
export class ToolCall<A = Record<string, unknown>> {
  readonly id: string
  readonly tool: string
  readonly arguments: A
  /** Your site's id for the user Suppo vouched for, or null. */
  readonly customerId: string | null
  /** The conversation, or null for a try from Suppo's dashboard. */
  readonly thread: { id: string; channel: string } | null
  readonly sentAt: string | null

  constructor(call: { id: string; tool: string; arguments: A; customerId: string | null; thread?: { id: string; channel: string } | null; sentAt?: string | null }) {
    this.id = call.id
    this.tool = call.tool
    this.arguments = call.arguments
    this.customerId = call.customerId
    this.thread = call.thread ?? null
    this.sentAt = call.sentAt ?? null
  }

  /** The call in Suppo's request body. */
  static fromPayload(payload: Record<string, unknown>): ToolCall {
    const customer = isRecord(payload.customer) ? payload.customer : {}
    const thread = isRecord(payload.thread) ? payload.thread : null
    const customerId = customer.id === undefined || customer.id === null || customer.id === '' ? null : String(customer.id)

    return new ToolCall({
      id: String(payload.call_id ?? ''),
      tool: String(payload.tool ?? ''),
      arguments: isRecord(payload.arguments) ? payload.arguments : {},
      customerId,
      thread: thread ? { id: String(thread.id ?? ''), channel: String(thread.channel ?? '') } : null,
      sentAt: typeof payload.sent_at === 'string' ? payload.sent_at : null,
    })
  }

  /** Your site's id for the user, or a "not_signed_in" answer to the assistant. */
  requireCustomer(): string {
    if (this.customerId === null) {
      throw ToolError.notSignedIn()
    }
    return this.customerId
  }
}

/** The tool as Suppo stores it (`PUT /api/v1/tools`). */
export interface ToolDefinition {
  name: string
  label: string
  description: string
  endpoint: string | undefined
  parameters: {
    type: 'object'
    properties: Record<string, Omit<Parameter, 'required'>>
    required: string[]
    additionalProperties: false
  }
  requires_identity: boolean
  timeout_ms?: number
  is_active: boolean
}

export interface ToolOptions<Ps extends Parameters> {
  /** The name the model calls the tool by: a-z, 0-9, and _, starting with a letter. */
  name: string
  /** What the customer sees while the tool runs, like "Checking your order". */
  label: string
  /** For the model: what the tool returns and for which questions to call it. */
  description: string
  /** At most 10. */
  parameters?: Ps
  /** Called only for users your site signed in (default true). Turn off for tools that read no one's own data. */
  requiresIdentity?: boolean
  /** How long Suppo waits for the reply: 1000 to 10000 ms, 5000 when not set. */
  timeoutMs?: number
  /** Where Suppo sends this tool's calls, when not the endpoint all tools share. */
  endpoint?: string
  /** An inactive tool stays registered but is never called (default true). */
  active?: boolean
  /** Returns the data the assistant reads, or throws ToolError for an answer such as "no such order". */
  handler: (call: ToolCall<ArgumentsOf<Ps>>) => unknown
}

export interface Tool<Ps extends Parameters = Parameters> extends Readonly<ToolOptions<Ps>> {
  /** The definition sent to Suppo, with `endpoint` when the tool has none of its own. */
  definition(endpoint?: string): ToolDefinition
}

const TOOL_NAME = /^[a-z][a-z0-9_]{1,63}$/
const PARAMETER_NAME = /^[a-z][a-z0-9_]{0,39}$/
export const MAX_PARAMETERS = 10

/**
 * One function of your server the assistant may call while it answers.
 *
 *     const getOrder = defineTool({
 *       name: 'get_order',
 *       label: 'Checking your order',
 *       description: 'Status, items, and tracking code of one of the user’s orders.',
 *       parameters: { order_number: { type: 'string', description: 'Like A-1043', required: true } },
 *       handler: async (call) => ({ order: await orders.find(call.requireCustomer(), call.arguments.order_number) }),
 *     })
 */
export function defineTool<const Ps extends Parameters = {}>(options: ToolOptions<Ps>): Tool<Ps> {
  if (!TOOL_NAME.test(options.name)) {
    throw new TypeError(`Tool name [${options.name}] must start with a lowercase letter and use only a-z, 0-9, and _ (2 to 64 characters).`)
  }
  const parameters: Parameters = options.parameters ?? {}
  const names = Object.keys(parameters)
  if (names.length > MAX_PARAMETERS) {
    throw new TypeError(`A tool may have at most ${MAX_PARAMETERS} parameters.`)
  }
  for (const name of names) {
    if (!PARAMETER_NAME.test(name)) {
      throw new TypeError(`Parameter [${name}] must start with a lowercase letter and use only a-z, 0-9, and _ (40 characters at most).`)
    }
    const parameter = parameters[name]
    if (parameter?.type === 'string' && parameter.enum !== undefined && parameter.enum.length === 0) {
      throw new TypeError(`The enum of parameter [${name}] must list at least one text.`)
    }
  }
  if (typeof options.handler !== 'function') {
    throw new TypeError(`Tool [${options.name}] needs a handler.`)
  }

  return Object.freeze({
    ...options,
    definition(endpoint?: string): ToolDefinition {
      const properties: ToolDefinition['parameters']['properties'] = {}
      const required: string[] = []
      for (const [name, { required: isRequired, ...property }] of Object.entries(parameters)) {
        properties[name] = property
        if (isRequired) {
          required.push(name)
        }
      }

      return {
        name: options.name,
        label: options.label,
        description: options.description,
        endpoint: options.endpoint ?? endpoint,
        parameters: { type: 'object', properties, required, additionalProperties: false },
        requires_identity: options.requiresIdentity ?? true,
        ...(options.timeoutMs !== undefined ? { timeout_ms: options.timeoutMs } : {}),
        is_active: options.active ?? true,
      }
    },
  })
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
