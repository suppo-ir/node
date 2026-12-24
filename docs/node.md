# Suppo tools for Node.js

`@suppo/node` serves your tools from Express, Next.js, Hono, Fastify, NestJS, or `node:http`, registers them with Suppo, and signs identity tokens for the widget. Node 20.19 or later; ES modules, with TypeScript types.

- [Install](#install)
- [Define tools](#define-tools)
- [Serve the endpoint](#serve-the-endpoint)
- [Refuse calls answered before](#refuse-calls-answered-before)
- [Register your tools with Suppo](#register-your-tools-with-suppo)
- [Identity tokens](#identity-tokens)
- [Test your tools](#test-your-tools)
- [Reference](#reference)

## Install

```bash
npm install @suppo/node
```

## Define tools

```js
// suppo/tools.js
import { defineTool, ToolError } from '@suppo/node'

export const getOrder = defineTool({
  name: 'get_order',
  label: 'Checking your order',
  description: 'Status, items, and tracking code of one of the user’s orders. For questions about an order, its delivery, or its parcel.',
  parameters: {
    order_number: { type: 'string', description: 'The order number, like A-1043', required: true, maxLength: 20 },
  },
  handler: async (call) => {
    const order = await orders.findForUser(call.requireCustomer(), call.arguments.order_number)
    if (!order) throw ToolError.notFound('No such order for this customer.')

    return { number: order.number, status: order.statusLabel, tracking_code: order.trackingCode }
  },
})

export const checkStock = defineTool({
  name: 'check_stock',
  label: 'Checking stock',
  description: 'Whether a product is in stock. For questions about availability.',
  parameters: { product: { type: 'string', description: 'The product name or SKU', required: true } },
  requiresIdentity: false,
  handler: async (call) => ({ in_stock: await inventory.has(call.arguments.product) }),
})
```

In TypeScript, `call.arguments` is typed from the parameters: `order_number` is a `string`, optional parameters may be `undefined`, and an `enum` becomes a union of its values.

| Option | Default | |
| --- | --- | --- |
| `name` | | What the model calls it: `a-z`, `0-9`, `_`, starting with a letter |
| `label` | | What the customer sees while it runs |
| `description` | | For the model: what it returns, for which questions ([writing it](tool-calls.md#defining-a-tool)) |
| `parameters` | `{}` | At most 10, each `{ type, description?, required?, ... }` with `type` `string` (`enum`, `maxLength`), `integer` or `number` (`minimum`, `maximum`), or `boolean` |
| `requiresIdentity` | `true` | `false` for tools that read no one's own data |
| `timeoutMs` | 5000 | 1000–10000 |
| `endpoint` | | An address of its own instead of the shared endpoint |
| `active` | `true` | `false` keeps it registered but never called |
| `handler` | | Receives the call; may be async |

Never a parameter for the user's id: the user comes from the call ([why](tool-calls.md#parameters)).

A handler returns an object (sent as JSON) or an array (sent as `{"items": [...]}`). To give the assistant an answer it can explain, throw `ToolError.notFound()`, `ToolError.forbidden()`, `ToolError.invalid()`, `ToolError.notSignedIn()`, or `new ToolError(code, message, status)` with a 4xx status. Anything else becomes a 500 the assistant sees as "unavailable", and goes to `onError`.

The call has `arguments`, `customerId` (your id for the user, or `null`), `requireCustomer()`, `tool`, `id`, `thread` (`{ id, channel }`, or `null` for a test from the tool editor), and `sentAt`. Check arguments against the user: they come from the conversation.

## Serve the endpoint

```js
// suppo/server.js
import { createToolServer } from '@suppo/node'
import { checkStock, getOrder } from './tools.js'

export const suppo = createToolServer({
  secret: process.env.SUPPO_TOOL_SECRET,
  tools: [getOrder, checkStock],
  onError: (error, call) => console.error(`Suppo tool ${call.tool} failed`, error),
})
```

The signature is over the exact bytes Suppo sent, so the server must get the raw body. [What it replies](tool-calls.md#what-the-libraries-reply).

**Express**: mount it before `express.json()`:

```js
app.post('/suppo/tools', suppo.middleware())
app.use(express.json())
```

If a JSON parser must run first, keep the raw body: `express.json({ verify: (req, res, buf) => { req.rawBody = buf } })`.

**Next.js** (App Router, `app/suppo/tools/route.js`):

```js
import { suppo } from '@/suppo/server'

export const POST = suppo.fetch
```

**Hono, Bun, Deno**:

```js
app.post('/suppo/tools', (c) => suppo.fetch(c.req.raw))
```

**Fastify**: keep JSON bodies raw in this route's scope:

```js
fastify.register(async (scope) => {
  scope.addContentTypeParser('application/json', { parseAs: 'buffer' }, (req, body, done) => done(null, body))
  scope.post('/suppo/tools', async (request, reply) => {
    const result = await suppo.handle({ method: request.method, headers: request.headers, body: request.body })
    reply.code(result.status).headers(result.headers).send(result.body)
  })
})
```

**NestJS**: create the app with `NestFactory.create(AppModule, { rawBody: true })`, then call `suppo.middleware()(req, res)` from a controller using `@Req()` and `@Res()`.

**`node:http`**: `http.createServer(suppo.middleware())`.

Any other framework: `await suppo.handle({ method, headers, body })` with the raw body returns `{ status, headers, body }` to send. For an endpoint of your own, `await suppo.verify({ headers, body })` returns the call or throws a `ToolError` (401, 400, or 409).

## Refuse calls answered before

A captured call sent again carries a valid signature for 5 minutes. By default the server remembers answered calls in memory, which covers one process. With several processes or machines, give it a store they share:

```js
const suppo = createToolServer({
  secret: process.env.SUPPO_TOOL_SECRET,
  tools,
  replay: { remember: async (id, seconds) => (await redis.set(`suppo:call:${id}`, '1', { NX: true, EX: seconds })) === 'OK' },
})
```

## Register your tools with Suppo

```js
// scripts/sync-suppo-tools.js: run on deploy, after the new code is live
import { SuppoClient } from '@suppo/node'
import { suppo } from '../suppo/server.js'

const client = new SuppoClient({ apiKey: process.env.SUPPO_API_KEY, baseUrl: process.env.SUPPO_API_URL })
const stored = await client.replaceTools(suppo.tools, { endpoint: 'https://shop.example.com/suppo/tools' })
console.log(`${stored.length} tools registered with Suppo.`)
```

**Tools not in the list are deleted in Suppo.** Run it from one place with every tool. It throws `SuppoApiError` (with `status`, `error`, and per-field `errors`) when Suppo refuses. `suppo.definitions(endpoint)` gives the JSON it sends.

## Identity tokens

So the widget's chats can use tools that need a user, sign the user your site has signed in and hand the token to the widget:

```js
import { identityToken } from '@suppo/node'

app.get('/suppo/identity', (req, res) => {
  res.json({
    token: req.user
      ? identityToken({ secret: process.env.SUPPO_IDENTITY_SECRET, userId: req.user.id, name: req.user.name, email: req.user.email })
      : null,
  })
})
```

```js
// in the browser, after sign-in and on every load; window.Suppo.logout() on sign-out
const { token } = await (await fetch('/suppo/identity')).json()
const identify = () => (token ? window.Suppo.identify(token) : window.Suppo.logout())
window.Suppo ? identify() : addEventListener('suppo:ready', identify, { once: true })
```

Pages rendered on the server can put the token in the script tag's `data-identity` instead (empty for guests). The `userId` you sign is what your tools receive as `customerId`. Tokens last an hour (`ttl` up to 86400 seconds).

## Test your tools

`signedCall()` from `@suppo/node/testing` makes a call signed the way Suppo signs it:

```js
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { signedCall } from '@suppo/node/testing'
import { createToolServer } from '@suppo/node'
import { getOrder } from '../suppo/tools.js'

test('shows the user their own order', async () => {
  const server = createToolServer({ secret: 'tsk_test', tools: [getOrder] })

  const reply = await server.handle(signedCall({ secret: 'tsk_test', tool: 'get_order', arguments: { order_number: 'A-1043' }, customerId: '42' }))

  assert.equal(reply.status, 200)
})
```

Leave out `customerId` for a visitor who is not signed in. To test through your framework, send `call.body` with `call.headers` to the route (for example with `supertest`).

## Reference

| Export | |
| --- | --- |
| `defineTool(options)` | A tool: definition and handler |
| `createToolServer(options)` | `secret` (a list when one endpoint serves several workspaces), `tools`, `tolerance` (300 s), `replay` (`false` turns it off), `onError` |
| `ToolServer` | `handle()`, `fetch`, `middleware()`, `verify()`, `run()`, `definitions()`, `tools` |
| `ToolCall`, `ToolError` | A call; an answer the assistant explains |
| `memoryReplayStore()` | The default replay store |
| `SuppoClient` | `replaceTools()`, `request()`; `fetch` option for your own HTTP client |
| `SuppoApiError` | Suppo refused a request |
| `identityToken(options)` | `secret`, `userId`, `name`, `email`, `ttl` |
| `sign()`, `verifySignature()` | The signature itself |
| `@suppo/node/testing`: `signedCall(options)` | Signed calls for tests |
