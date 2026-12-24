# @suppo/node

Answer Suppo's tool calls from Node.js (Express, Next.js, Hono, Fastify, NestJS, `node:http`): check that a call came from Suppo, run the tool it names, and reply in the shape the assistant reads. Also registers your tools with Suppo and signs identity tokens for the widget's signed-in users.

```bash
npm install @suppo/node
```

```js
import express from 'express'
import { createToolServer, defineTool, ToolError } from '@suppo/node'

const getOrder = defineTool({
  name: 'get_order',
  label: 'Checking your order',
  description: 'Status and tracking code of one of the user’s orders.',
  parameters: { order_number: { type: 'string', description: 'Like A-1043', required: true } },
  handler: async (call) => {
    const order = await orders.findForUser(call.requireCustomer(), call.arguments.order_number)
    if (!order) throw ToolError.notFound('No such order for this customer.')
    return { number: order.number, status: order.status }
  },
})

const suppo = createToolServer({ secret: process.env.SUPPO_TOOL_SECRET, tools: [getOrder] })

const app = express()
app.post('/suppo/tools', suppo.middleware()) // before express.json()
```

## Guides

- [Node.js](docs/node.md)
- [Tool calls: the reference](docs/tool-calls.md): the request Suppo sends, the replies, the limits, and identity tokens

For PHP and Laravel there is [`suppo/suppo-php`](https://github.com/suppo-ir/php), and for the widget in React and Next.js [`@suppo/react`](https://github.com/suppo-ir/react).

## Before you start

In Suppo's dashboard:

1. **Plan.** The workspace's plan must include tools.
2. **Signing secret.** Workspace settings → Tools → create the key. Keep it as `SUPPO_TOOL_SECRET`.
3. **API key.** Workspace settings → API. Keep it as `SUPPO_API_KEY`; it registers your tools.
4. **Answering model.** Workspace settings → Assistant: a model that can call tools (the Tools section says when it cannot).
5. **Identity secret**, if the widget's signed-in users should get their own data: widget page → Install → Signed-in users. Keep it as `SUPPO_IDENTITY_SECRET`.

Your endpoint must be a public `https://` address on port 443; Suppo does not call IP addresses, `localhost`, or private networks. To try tools from your machine, expose it through a tunnel (such as `cloudflared` or `ngrok`) and register the tunnel's address.

| Variable | Used for |
| --- | --- |
| `SUPPO_TOOL_SECRET` | Checking that calls came from Suppo |
| `SUPPO_API_URL` | Suppo's API address, like `https://api.example.com` |
| `SUPPO_API_KEY` | Registering your tools |
| `SUPPO_IDENTITY_SECRET` | Identity tokens for the widget |

Keep all of them on your server only.

## Development

`npm install`, `npm test`, `npm run typecheck`, `npm run build`.

## License

[MIT](LICENSE)
