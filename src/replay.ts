/**
 * Remembers the call ids already answered, so a call sent again (the same
 * signed request replayed) is refused. `remember` records `callId` for
 * `seconds` and returns false when it was already recorded; it must be
 * atomic (like Redis `SET NX`), or two copies can both pass.
 */
export interface ReplayStore {
  remember(callId: string, seconds: number): boolean | Promise<boolean>
}

/**
 * Call ids kept in this process: enough for one server process. With
 * several processes or machines, use a store they share:
 *
 *     const replay = { remember: async (id, seconds) => (await redis.set(`suppo:call:${id}`, '1', { NX: true, EX: seconds })) === 'OK' }
 */
export function memoryReplayStore(): ReplayStore {
  const calls = new Map<string, number>()

  return {
    remember(callId, seconds) {
      const now = Date.now()
      for (const [id, expires] of calls) {
        if (expires <= now) {
          calls.delete(id)
        }
      }
      if (calls.has(callId)) {
        return false
      }
      calls.set(callId, now + seconds * 1000)
      return true
    },
  }
}
