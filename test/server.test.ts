import assert from 'node:assert/strict'
import { createServer, request as httpRequest } from 'node:http'
import type { AddressInfo } from 'node:net'
import { describe, it } from 'node:test'
import { createToolServer, defineTool, sign, ToolError, type ToolCall } from '../src/index.ts'
import { signedCall } from '../src/testing.ts'

const secret = 'tsk_test'

function orderTool(handler?: (call: ToolCall<{ order_number: string }>) => unknown) {
  return defineTool({
    name: 'get_order',
    label: 'Checking your order',
    description: 'One of the user’s orders.',
    parameters: { order_number: { type: 'string', required: true } },
    handler: handler ?? ((call) => ({ order: { number: call.arguments.order_number, user: call.customerId } })),
  })
}

const mustNotRun = () => {
  throw new Error('must not run')
}

describe('handle', () => {
  it('answers a signed call with the data its handler returns', async () => {
    const server = createToolServer({ secret, tools: [orderTool()] })

    const reply = await server.handle(signedCall({ secret, tool: 'get_order', arguments: { order_number: 'A-1043' }, customerId: 42 }))

    assert.equal(reply.status, 200)
    assert.deepEqual(reply.headers, { 'Content-Type': 'application/json' })
    assert.deepEqual(JSON.parse(reply.body), { order: { number: 'A-1043', user: '42' } })
  })

  it('signs the way Suppo signs', () => {
    assert.equal(sign(secret, 1765000000, '{"call_id":"c1","tool":"get_order"}'), 'sha256=c019c8c577eadc275c7bb36a7616ce06b324081018522da1ecb358914d74373e')
  })

  it('returns 401 when the call is signed with another secret', async () => {
    const server = createToolServer({ secret, tools: [orderTool(mustNotRun)] })

    const reply = await server.handle(signedCall({ secret: 'tsk_other', tool: 'get_order', customerId: '42' }))

    assert.equal(reply.status, 401)
    assert.equal(JSON.parse(reply.body).error, 'invalid_signature')
  })

  it('returns 401 when the body was changed after signing', async () => {
    const server = createToolServer({ secret, tools: [orderTool(mustNotRun)] })
    const call = signedCall({ secret, tool: 'get_order', arguments: { order_number: 'A-1' }, customerId: '42' })

    const reply = await server.handle({ ...call, body: call.body.replace('"42"', '"7"') })

    assert.equal(reply.status, 401)
  })

  it('returns 401 when the call is older than five minutes', async () => {
    const server = createToolServer({ secret, tools: [orderTool()] })

    const reply = await server.handle(signedCall({ secret, tool: 'get_order', customerId: '42', timestamp: Math.floor(Date.now() / 1000) - 301 }))

    assert.equal(reply.status, 401)
  })

  it('accepts calls signed with any of several workspaces’ secrets', async () => {
    const server = createToolServer({ secret: ['tsk_production', 'tsk_staging'], tools: [orderTool()] })

    const reply = await server.handle(signedCall({ secret: 'tsk_staging', tool: 'get_order', arguments: { order_number: 'A-1' }, customerId: '42' }))

    assert.equal(reply.status, 200)
  })

  it('returns 409 when the same call arrives twice', async () => {
    const server = createToolServer({ secret, tools: [orderTool()] })
    const call = signedCall({ secret, tool: 'get_order', arguments: { order_number: 'A-1' }, customerId: '42' })
    await server.handle(call)

    const reply = await server.handle(call)

    assert.equal(reply.status, 409)
    assert.equal(JSON.parse(reply.body).error, 'duplicate_call')
  })

  it('returns 404 for a tool this server does not have', async () => {
    const server = createToolServer({ secret, tools: [orderTool()] })

    const reply = await server.handle(signedCall({ secret, tool: 'get_invoice', customerId: '42' }))

    assert.equal(reply.status, 404)
    assert.equal(JSON.parse(reply.body).error, 'unknown_tool')
  })

  it('returns 403 without running a tool that needs a user when none was vouched for', async () => {
    const server = createToolServer({ secret, tools: [orderTool(mustNotRun)] })

    const reply = await server.handle(signedCall({ secret, tool: 'get_order', arguments: { order_number: 'A-1' } }))

    assert.equal(reply.status, 403)
    assert.equal(JSON.parse(reply.body).error, 'not_signed_in')
  })

  it('runs a tool that needs no user for anyone', async () => {
    const stock = defineTool({ name: 'check_stock', label: 'Checking stock', description: 'Stock.', requiresIdentity: false, handler: () => ({ in_stock: true }) })
    const server = createToolServer({ secret, tools: [stock] })

    const reply = await server.handle(signedCall({ secret, tool: 'check_stock' }))

    assert.equal(reply.body, '{"in_stock":true}')
  })

  it('replies with the status and message of a tool error', async () => {
    const server = createToolServer({ secret, tools: [orderTool(() => { throw ToolError.notFound('No such order for this customer.') })] })

    const reply = await server.handle(signedCall({ secret, tool: 'get_order', arguments: { order_number: 'A-9999' }, customerId: '42' }))

    assert.equal(reply.status, 404)
    assert.deepEqual(JSON.parse(reply.body), { error: 'not_found', message: 'No such order for this customer.' })
  })

  it('returns 500 and reports any other failure of the handler', async () => {
    const reported: [unknown, string][] = []
    const server = createToolServer({
      secret,
      tools: [orderTool(async () => { throw new Error('database is down') })],
      onError: (error, call) => reported.push([(error as Error).message, call.tool]),
    })

    const reply = await server.handle(signedCall({ secret, tool: 'get_order', arguments: { order_number: 'A-1' }, customerId: '42' }))

    assert.equal(reply.status, 500)
    assert.doesNotMatch(reply.body, /database is down/)
    assert.deepEqual(reported, [['database is down', 'get_order']])
  })

  for (const [name, returned, body] of [
    ['an array as items', [{ number: 'A-1' }], '{"items":[{"number":"A-1"}]}'],
    ['a value as result', 'shipped', '{"result":"shipped"}'],
    ['nothing as a null result', undefined, '{"result":null}'],
  ] as const) {
    it(`sends ${name}`, async () => {
      const server = createToolServer({ secret, tools: [orderTool(() => returned)] })

      const reply = await server.handle(signedCall({ secret, tool: 'get_order', arguments: { order_number: 'A-1' }, customerId: '42' }))

      assert.equal(reply.body, body)
    })
  }

  it('returns 405 for anything but POST', async () => {
    const server = createToolServer({ secret, tools: [orderTool()] })

    const reply = await server.handle({ method: 'GET', headers: {}, body: '' })

    assert.equal(reply.status, 405)
    assert.equal(reply.headers.Allow, 'POST')
  })

  it('refuses to start without a secret', () => {
    assert.throws(() => createToolServer({ secret: [undefined, ''], tools: [] }), TypeError)
  })
})

describe('adapters', () => {
  it('answers fetch-style requests', async () => {
    const server = createToolServer({ secret, tools: [orderTool()] })
    const call = signedCall({ secret, tool: 'get_order', arguments: { order_number: 'A-1043' }, customerId: '42' })

    const response = await server.fetch(new Request('https://shop.example.com/suppo/tools', { method: 'POST', headers: call.headers, body: call.body }))

    assert.equal(response.status, 200)
    assert.deepEqual(await response.json(), { order: { number: 'A-1043', user: '42' } })
  })

  it('answers through node:http, reading the raw body itself', async () => {
    const server = createToolServer({ secret, tools: [orderTool()] })
    const call = signedCall({ secret, tool: 'get_order', arguments: { order_number: 'سفارش ۱' }, customerId: '42' })

    const { status, body } = await post(createServer(server.middleware()), call)

    assert.equal(status, 200)
    assert.deepEqual(JSON.parse(body), { order: { number: 'سفارش ۱', user: '42' } })
  })

  it('uses a raw body a framework kept, and refuses one it parsed', async () => {
    const server = createToolServer({ secret, tools: [orderTool()], replay: false })
    const call = signedCall({ secret, tool: 'get_order', arguments: { order_number: 'A-1' }, customerId: '42' })
    const middleware = server.middleware()
    const kept = createServer((req, res) => {
      const chunks: Buffer[] = []
      req.on('data', (chunk: Buffer) => chunks.push(chunk)).on('end', () => {
        Object.assign(req, { rawBody: Buffer.concat(chunks), body: JSON.parse(Buffer.concat(chunks).toString()), _body: true })
        middleware(req, res)
      })
    })
    const parsed = createServer((req, res) => {
      req.resume().on('end', () => {
        Object.assign(req, { body: {}, _body: true })
        middleware(req, res, (error) => res.writeHead(500).end(String((error as Error).message)))
      })
    })

    const fromKept = await post(kept, call)
    const fromParsed = await post(parsed, call)

    assert.equal(fromKept.status, 200)
    assert.equal(fromParsed.status, 500)
    assert.match(fromParsed.body, /already parsed/)
  })
})

/** Sends the call to a fresh local server and closes it. */
async function post(server: ReturnType<typeof createServer>, call: ReturnType<typeof signedCall>): Promise<{ status: number; body: string }> {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as AddressInfo
  try {
    return await new Promise((resolve, reject) => {
      const request = httpRequest({ host: '127.0.0.1', port, method: 'POST', path: '/suppo/tools', headers: call.headers }, (response) => {
        const chunks: Buffer[] = []
        response.on('data', (chunk: Buffer) => chunks.push(chunk)).on('end', () => resolve({ status: response.statusCode ?? 0, body: Buffer.concat(chunks).toString() }))
      })
      request.on('error', reject).end(call.body)
    })
  } finally {
    server.close()
  }
}
