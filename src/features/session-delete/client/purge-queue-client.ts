import type { Fetcher } from './delete-client.js'

/** Browser-relative route the settings row fetches the purge queue through. */
export const BILI_PURGE_ROUTE = 'api/oliver-qol/session.biliPurge'

/** One queued session as the host reports it. */
export interface PurgeQueueEntrySnapshot {
  readonly id: string
  readonly enqueuedAt: number
  readonly attempts: number
}

/** The host purge-queue snapshot. */
export interface PurgeQueueSnapshot {
  readonly entries: readonly PurgeQueueEntrySnapshot[]
  readonly running: boolean
}

/** One refused purge-queue request reported by the host route. */
export class BiliPurgeClientError extends Error {
  override readonly name = 'BiliPurgeClientError'

  /**
   * @param code - stable host failure code, `internal` when none arrived.
   * @param message - host-provided or fallback text.
   * @param status - HTTP status of the refusal; 0 for a malformed payload.
   */
  constructor(
    readonly code: string,
    message: string,
    readonly status: number,
  ) {
    super(message)
  }
}

/** The host reports the feature off when the purge route answers `disabled`. */
export const BILI_PURGE_DISABLED_CODE = 'disabled'

/**
 * Read the host purge-queue snapshot.
 * @param fetcher - HTTP carrier.
 * @returns the queue snapshot.
 * @throws {BiliPurgeClientError} when the route refuses or answers garbage.
 */
export async function requestPurgeStatus(fetcher: Fetcher): Promise<PurgeQueueSnapshot> {
  return requestSnapshot(fetcher, 'status')
}

/**
 * Ask the host for one immediate purge pass.
 * @param fetcher - HTTP carrier.
 * @returns the queue snapshot after the pass.
 * @throws {BiliPurgeClientError} when the route refuses.
 */
export async function requestPurgeRetry(fetcher: Fetcher): Promise<PurgeQueueSnapshot> {
  return requestSnapshot(fetcher, 'retry')
}

async function requestSnapshot(
  fetcher: Fetcher,
  action: 'status' | 'retry',
): Promise<PurgeQueueSnapshot> {
  const response = await fetcher(BILI_PURGE_ROUTE, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ action }),
  })
  const payload: unknown = await response.json().catch(() => undefined)
  if (!response.ok) {
    const code = codeOf(payload) ?? 'internal'
    const message = messageOf(payload) ?? `billion-context request failed with HTTP ${response.status}`
    throw new BiliPurgeClientError(code, message, response.status)
  }
  const snapshot = snapshotOf(payload)
  if (snapshot === undefined) {
    throw new BiliPurgeClientError('internal', 'unexpected billion-context response', 0)
  }
  return snapshot
}

function codeOf(payload: unknown): string | undefined {
  const code = fieldOf(payload, 'code')
  return typeof code === 'string' ? code : undefined
}

function messageOf(payload: unknown): string | undefined {
  const message = fieldOf(payload, 'message')
  return typeof message === 'string' ? message : undefined
}

function snapshotOf(payload: unknown): PurgeQueueSnapshot | undefined {
  const running = fieldOf(payload, 'running')
  const entries = fieldOf(payload, 'entries')
  if (typeof running !== 'boolean' || !Array.isArray(entries)) return undefined
  const parsed: PurgeQueueEntrySnapshot[] = []
  for (const entry of entries) {
    const id = fieldOf(entry, 'id')
    const enqueuedAt = fieldOf(entry, 'enqueuedAt')
    const attempts = fieldOf(entry, 'attempts')
    if (typeof id !== 'string' || typeof enqueuedAt !== 'number' || typeof attempts !== 'number') {
      return undefined
    }
    parsed.push({ id, enqueuedAt, attempts })
  }
  return { entries: parsed, running }
}

function fieldOf(payload: unknown, key: string): unknown {
  if (typeof payload !== 'object' || payload === null) return undefined
  return Reflect.get(payload, key)
}
