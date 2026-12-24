import { randomUUID } from 'node:crypto'
import { sign } from './signature.ts'

/**
 * A tool call signed the way Suppo signs it, for your own tests:
 *
 *     const call = signedCall({ secret: 'test-secret', tool: 'get_order', arguments: { order_number: 'A-1043' }, customerId: '42' })
 *     const reply = await server.handle(call)
 */
export function signedCall(options: {
  secret: string
  tool: string
  arguments?: Record<string, unknown>
  /** Your id for the user the call is for; null or left out for no signed-in user. */
  customerId?: string | number | null
  /** The conversation's channel (widget, api, playground, ...); null for a try from the dashboard. */
  channel?: string | null
  timestamp?: number
  callId?: string
}): { id: string; method: 'POST'; headers: Record<string, string>; body: string } {
  const id = options.callId ?? randomUUID()
  const timestamp = options.timestamp ?? Math.floor(Date.now() / 1000)
  const channel = options.channel === undefined ? 'widget' : options.channel
  const body = JSON.stringify({
    call_id: id,
    tool: options.tool,
    arguments: options.arguments ?? {},
    customer: options.customerId === undefined || options.customerId === null ? null : { id: String(options.customerId) },
    thread: channel === null ? null : { id: randomUUID(), channel },
    sent_at: new Date(timestamp * 1000).toISOString().replace(/\.\d{3}Z$/, '+00:00'),
  })

  return {
    id,
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'User-Agent': 'Suppo-Tools/1.0',
      'X-Suppo-Call': id,
      'X-Suppo-Timestamp': String(timestamp),
      'X-Suppo-Signature': sign(options.secret, timestamp, body),
    },
    body,
  }
}
