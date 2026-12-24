import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { defineTool, identityToken, SuppoApiError, SuppoClient } from '../src/index.ts'

describe('defineTool', () => {
  it('describes the tool the way Suppo stores it, with the shared endpoint', () => {
    const tool = defineTool({
      name: 'get_order',
      label: 'Checking your order',
      description: 'Status of one of the user’s orders.',
      parameters: {
        order_number: { type: 'string', description: 'Like A-1043', required: true, maxLength: 20 },
        detail: { type: 'string', enum: ['short', 'full'] },
        page: { type: 'integer', minimum: 1, maximum: 10 },
        with_items: { type: 'boolean' },
      },
      timeoutMs: 3000,
      handler: (call) => {
        // Typed from the parameters: a required string, an optional union.
        const number: string = call.arguments.order_number
        const detail: 'short' | 'full' | undefined = call.arguments.detail
        return { number, detail }
      },
    })

    assert.deepEqual(tool.definition('https://shop.example.com/suppo/tools'), {
      name: 'get_order',
      label: 'Checking your order',
      description: 'Status of one of the user’s orders.',
      endpoint: 'https://shop.example.com/suppo/tools',
      parameters: {
        type: 'object',
        properties: {
          order_number: { type: 'string', description: 'Like A-1043', maxLength: 20 },
          detail: { type: 'string', enum: ['short', 'full'] },
          page: { type: 'integer', minimum: 1, maximum: 10 },
          with_items: { type: 'boolean' },
        },
        required: ['order_number'],
        additionalProperties: false,
      },
      requires_identity: true,
      timeout_ms: 3000,
      is_active: true,
    })
  })

  it('keeps a tool’s own endpoint and switches', () => {
    const tool = defineTool({ name: 'list_orders', label: 'x', description: 'y', endpoint: 'https://orders.example.com/suppo', requiresIdentity: false, active: false, handler: () => ({}) })

    const definition = tool.definition('https://shop.example.com/suppo/tools')

    assert.equal(definition.endpoint, 'https://orders.example.com/suppo')
    assert.equal(definition.requires_identity, false)
    assert.equal(definition.is_active, false)
    assert.equal(JSON.stringify(definition.parameters.properties), '{}')
    assert.equal('timeout_ms' in definition, false)
  })

  for (const name of ['Get_order', 'g', '1tool', 'get-order']) {
    it(`rejects the tool name ${name}`, () => {
      assert.throws(() => defineTool({ name, label: 'x', description: 'y', handler: () => ({}) }), TypeError)
    })
  }

  it('rejects parameter names Suppo refuses and an eleventh parameter', () => {
    const eleven = Object.fromEntries(Array.from({ length: 11 }, (_, n) => [`field_${n}`, { type: 'string' as const }]))

    assert.throws(() => defineTool({ name: 'get_order', label: 'x', description: 'y', parameters: { orderNumber: { type: 'string' } }, handler: () => ({}) }), TypeError)
    assert.throws(() => defineTool({ name: 'search', label: 'x', description: 'y', parameters: eleven, handler: () => ({}) }), /at most 10/)
  })
})

describe('identityToken', () => {
  it('signs the user into the same HS256 token as the PHP library', () => {
    const token = identityToken({ secret: 'isk_test', userId: 42, name: 'Maryam', email: 'maryam@example.com', now: 1765000000 })

    assert.equal(token, 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiI0MiIsIm5hbWUiOiJNYXJ5YW0iLCJlbWFpbCI6Im1hcnlhbUBleGFtcGxlLmNvbSIsImlhdCI6MTc2NTAwMDAwMCwiZXhwIjoxNzY1MDAzNjAwfQ.3sNwifyri1S2JDfvuMSAbx0nwHfviIVIiSm5QZ9DQMI')
  })

  it('refuses tokens valid longer than Suppo accepts, and a missing secret', () => {
    assert.throws(() => identityToken({ secret: 'isk_test', userId: 42, ttl: 86401 }), RangeError)
    assert.throws(() => identityToken({ secret: '', userId: 42 }), TypeError)
  })
})

describe('SuppoClient', () => {
  function fakeFetch(status: number, body: unknown) {
    const requests: { url: string; init: RequestInit }[] = []
    const fetch = (async (url: string, init: RequestInit) => {
      requests.push({ url, init })
      return new Response(typeof body === 'string' ? body : JSON.stringify(body), { status })
    }) as unknown as typeof globalThis.fetch
    return { fetch, requests }
  }

  it('sends the whole tool set with the API key', async () => {
    const { fetch, requests } = fakeFetch(200, { data: [{ id: 't1', name: 'get_order' }] })
    const client = new SuppoClient({ apiKey: 'sk_test', baseUrl: 'https://api.example.com', fetch })
    const tool = defineTool({ name: 'get_order', label: 'Checking your order', description: 'y', handler: () => ({}) })

    const stored = await client.replaceTools([tool], { endpoint: 'https://shop.example.com/suppo/tools' })

    assert.deepEqual(stored, [{ id: 't1', name: 'get_order' }])
    assert.equal(requests.length, 1)
    assert.equal(requests[0]?.url, 'https://api.example.com/api/v1/tools')
    assert.equal(requests[0]?.init.method, 'PUT')
    assert.equal((requests[0]?.init.headers as Record<string, string>).Authorization, 'Bearer sk_test')
    assert.equal(JSON.parse(String(requests[0]?.init.body)).tools[0].endpoint, 'https://shop.example.com/suppo/tools')
  })

  it('keeps an API address that already has a path', async () => {
    const { fetch, requests } = fakeFetch(200, { data: [] })
    const client = new SuppoClient({ apiKey: 'sk_test', baseUrl: 'https://example.com/suppo/api/v1/', fetch })

    await client.replaceTools([])

    assert.equal(requests[0]?.url, 'https://example.com/suppo/api/v1/tools')
  })

  it('throws the API’s error with the messages per field', async () => {
    const { fetch } = fakeFetch(422, { error: 'validation_failed', message: 'The given data was invalid.', errors: { 'tools.0.endpoint': ['The endpoint must be a public HTTPS address.'] } })
    const client = new SuppoClient({ apiKey: 'sk_test', baseUrl: 'https://api.example.com', fetch })

    await assert.rejects(client.replaceTools([]), (error: unknown) => {
      assert.ok(error instanceof SuppoApiError)
      assert.equal(error.status, 422)
      assert.equal(error.error, 'validation_failed')
      assert.match(error.message, /tools\.0\.endpoint: The endpoint must be a public HTTPS address\./)
      return true
    })
  })

  it('throws a generic error for a reply that is not Suppo’s', async () => {
    const { fetch } = fakeFetch(502, '<html>Bad gateway</html>')
    const client = new SuppoClient({ apiKey: 'sk_test', baseUrl: 'https://api.example.com', fetch })

    await assert.rejects(client.replaceTools([]), /HTTP 502/)
  })
})
