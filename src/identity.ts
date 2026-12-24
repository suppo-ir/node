import { createHmac } from 'node:crypto'

/** The longest a token may stay valid, in seconds (Suppo refuses longer ones). */
export const MAX_IDENTITY_TTL = 86400

/**
 * The token that tells Suppo's widgets who is signed in to your site: an
 * HS256 JWT signed with your identity secret. Its `sub` is what your tools
 * receive as the call's customer id. Make it on your server only; the secret
 * must never reach the browser.
 */
export function identityToken(options: {
  secret: string
  /** Your id for the user: what your tools receive as `call.customerId`. */
  userId: string | number
  name?: string | null
  email?: string | null
  /** Seconds until it expires (default 3600, at most 86400). */
  ttl?: number
  now?: number
}): string {
  const userId = String(options.userId)
  const ttl = options.ttl ?? 3600
  if (!options.secret) {
    throw new TypeError("Set the identity secret (SUPPO_IDENTITY_SECRET) made on Suppo's widget page.")
  }
  if (userId === '' || Buffer.byteLength(userId) > 191) {
    throw new TypeError('The user id must be 1 to 191 characters.')
  }
  if (!Number.isInteger(ttl) || ttl < 1 || ttl > MAX_IDENTITY_TTL) {
    throw new RangeError(`The token must expire within 1 to ${MAX_IDENTITY_TTL} seconds.`)
  }

  const now = options.now ?? Math.floor(Date.now() / 1000)
  const claims: Record<string, string | number> = { sub: userId }
  if (options.name) {
    claims.name = options.name
  }
  if (options.email) {
    claims.email = options.email
  }
  claims.iat = now
  claims.exp = now + ttl

  const signed = `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode(claims)}`
  return `${signed}.${createHmac('sha256', options.secret).update(signed).digest('base64url')}`
}

function encode(value: unknown): string {
  return Buffer.from(JSON.stringify(value)).toString('base64url')
}
