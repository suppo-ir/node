import type { Tool, ToolDefinition } from './tools.ts'

/** Suppo's API refused a request: {"error": code, "message": text}, and for validation the messages per field. */
export class SuppoApiError extends Error {
  readonly status: number
  readonly error: string
  readonly errors: Record<string, string[]>

  constructor(status: number, error: string, message: string, errors: Record<string, string[]> = {}) {
    const details = Object.entries(errors).map(([field, messages]) => `${field}: ${messages.join(' ')}`)
    super(`[${error}] ${message} ${details.join('; ')}`.trim())
    this.name = 'SuppoApiError'
    this.status = status
    this.error = error
    this.errors = errors
  }
}

/** A tool as Suppo stored it. */
export interface StoredTool extends Omit<ToolDefinition, 'endpoint' | 'timeout_ms'> {
  id: string
  endpoint: string
  timeout_ms: number
  last_called_at: string | null
  last_error: string | null
  created_at: string
  updated_at: string
}

/**
 * Suppo's API for your server (`/api/v1`), with one of your workspace's API keys.
 *
 *     const suppo = new SuppoClient({ apiKey: process.env.SUPPO_API_KEY, baseUrl: 'https://api.example.com' })
 *     await suppo.replaceTools(tools, { endpoint: 'https://shop.example.com/suppo/tools' })
 */
export class SuppoClient {
  readonly #apiKey: string
  readonly #baseUrl: string
  readonly #fetch: typeof fetch

  constructor(options: {
    apiKey: string | undefined
    /** Suppo's API address; `/api/v1` is added when it has no path. */
    baseUrl: string | undefined
    fetch?: typeof fetch
  }) {
    if (!options.apiKey) {
      throw new TypeError("Set the API key (SUPPO_API_KEY) made in Suppo's API settings.")
    }
    let url: URL
    try {
      url = new URL(options.baseUrl ?? '')
    } catch {
      throw new TypeError("Set Suppo's API address (SUPPO_API_URL), like https://api.example.com.")
    }
    const base = url.href.replace(/\/+$/, '')
    this.#apiKey = options.apiKey
    this.#baseUrl = url.pathname === '/' ? `${base}/api/v1` : base
    this.#fetch = options.fetch ?? globalThis.fetch
  }

  /**
   * Makes `tools` the workspace's whole set: tools are matched by name, and
   * those not listed are deleted. `endpoint` is the address of your tool
   * endpoint, for tools without one of their own.
   */
  async replaceTools(tools: readonly (Tool<any> | ToolDefinition)[], options: { endpoint?: string } = {}): Promise<StoredTool[]> {
    const definitions = tools.map((tool) => ('handler' in tool ? tool.definition(options.endpoint) : tool))
    const reply = await this.request<{ data?: StoredTool[] }>('PUT', '/tools', { tools: definitions })

    return reply.data ?? []
  }

  /** Any request to the API; throws SuppoApiError when it is refused. */
  async request<T = unknown>(method: string, path: string, body?: unknown): Promise<T> {
    const response = await this.#fetch(`${this.#baseUrl}/${path.replace(/^\/+/, '')}`, {
      method,
      headers: {
        Authorization: `Bearer ${this.#apiKey}`,
        Accept: 'application/json',
        'Content-Type': 'application/json',
        'User-Agent': 'suppo-node/0.1',
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      redirect: 'error',
    })
    const text = await response.text()
    let reply: unknown = null
    try {
      reply = text === '' ? null : JSON.parse(text)
    } catch {
      reply = null
    }

    if (!response.ok) {
      const error = reply as { error?: unknown; message?: unknown; errors?: unknown } | null
      if (typeof error?.error !== 'string') {
        throw new SuppoApiError(response.status, 'http_error', `Suppo's API answered with HTTP ${response.status}.`)
      }
      throw new SuppoApiError(response.status, error.error, String(error.message ?? ''), (error.errors ?? {}) as Record<string, string[]>)
    }

    return reply as T
  }
}
