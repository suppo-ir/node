import { createHmac, timingSafeEqual } from 'node:crypto'

/** How far, in seconds, a call's timestamp may be from this server's clock. */
export const TOLERANCE = 300

/**
 * The X-Suppo-Signature value: "sha256=" and the hex HMAC-SHA256 of
 * "{timestamp}.{raw body}" with your tool secret.
 */
export function sign(secret: string, timestamp: number | string, body: string | Uint8Array): string {
  return 'sha256=' + createHmac('sha256', secret).update(`${timestamp}.`).update(body).digest('hex')
}

/**
 * Whether `signature` was made with one of `secrets` over the exact `body`,
 * and `timestamp` is within `tolerance` seconds of now.
 */
export function verifySignature(options: {
  secrets: string | readonly (string | null | undefined)[]
  timestamp: string | null | undefined
  signature: string | null | undefined
  body: string | Uint8Array
  tolerance?: number
  now?: number
}): boolean {
  const { timestamp, signature, body } = options
  const now = options.now ?? Math.floor(Date.now() / 1000)
  if (!timestamp || !/^\d+$/.test(timestamp) || Math.abs(now - Number(timestamp)) > (options.tolerance ?? TOLERANCE) || !signature) {
    return false
  }

  const given = Buffer.from(signature)
  const secrets = typeof options.secrets === 'string' ? [options.secrets] : options.secrets

  return secrets.some((secret) => {
    if (!secret) {
      return false
    }
    const expected = Buffer.from(sign(secret, timestamp, body))
    return expected.length === given.length && timingSafeEqual(expected, given)
  })
}
