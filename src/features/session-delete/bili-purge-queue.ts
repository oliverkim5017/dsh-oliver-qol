import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import type { PurgeOutcome } from './billion-context.js'

/** Name of the queue file under the session-delete state directory. */
export const BILI_PURGE_QUEUE_FILE = 'bili-purge-queue.json'
/** Retry cadence of the durable queue. */
export const BILI_PURGE_RETRY_INTERVAL_MS = 60_000
/** Wall clock budget for one drain pass; the rest waits for the next tick. */
export const BILI_PURGE_PASS_BUDGET_MS = 120_000
/** On-disk format version; unknown versions are treated like corruption. */
export const BILI_PURGE_FILE_VERSION = 1

/** One session id waiting for its compressed state to disappear. */
export interface PurgeQueueEntry {
  readonly id: string
  /** Epoch milliseconds of the first enqueue. */
  readonly enqueuedAt: number
  /** Purge attempts made so far. */
  readonly attempts: number
}

/** What `status()` reports to the settings row and the route. */
export interface PurgeQueueStatus {
  readonly entries: readonly PurgeQueueEntry[]
  readonly running: boolean
}

/** Diagnostics sink; a purged pass logs one info line, failures are warned. */
export interface PurgeQueueLogger {
  warn(message: string): void
  info(message: string): void
}

/** The queue as the rest of the plugin sees it. */
export interface BiliPurgeQueue {
  /** Append ids; the first one kicks a pass immediately, returns the queued count. */
  enqueue(sessionIds: readonly string[]): number
  status(): PurgeQueueStatus
  /** Run one pass now (or join the pass in flight); resolves to the purge count. */
  runNow(): Promise<number>
  /** Load the persisted queue and start the interval. */
  start(): void
  /** Stop the interval; the persisted queue stays. */
  stop(): void
}

/** Everything the queue reads from the host. */
export interface PurgeQueueOptions {
  /** Absolute path of the persisted queue file. */
  readonly filePath: string
  readonly logger: PurgeQueueLogger
  /** One attempt against the CLI; see `attemptBillionContextPurge`. */
  readonly attempt: (sessionId: string) => Promise<PurgeOutcome>
  readonly now?: () => number
  readonly intervalMs?: number
  readonly budgetMs?: number
}

/**
 * Create the durable purge queue. Entries are persisted before and after
 * every pass, so a crash leaves at most the ids that were mid-flight for the
 * next interval. A failed entry stays queued with one more attempt and the
 * pass moves on to the rest; the next pass retries it. Nothing here throws.
 * @param options - file, logger, attempt and tunables.
 * @returns the queue handle.
 */
export function createBiliPurgeQueue(options: PurgeQueueOptions): BiliPurgeQueue {
  let entries: PurgeQueueEntry[] = []
  let running = false
  let pass: Promise<number> | undefined
  let interval: ReturnType<typeof setInterval> | undefined
  let warnedCorrupt = false
  let warnedPersist = false
  const now = options.now ?? Date.now
  const intervalMs = options.intervalMs ?? BILI_PURGE_RETRY_INTERVAL_MS
  const budgetMs = options.budgetMs ?? BILI_PURGE_PASS_BUDGET_MS

  const persist = (): void => {
    try {
      mkdirSync(dirname(options.filePath), { recursive: true })
      const tmp = `${options.filePath}.tmp`
      writeFileSync(tmp, JSON.stringify({ version: BILI_PURGE_FILE_VERSION, entries }), 'utf8')
      renameSync(tmp, options.filePath)
    } catch (error) {
      if (!warnedPersist) {
        warnedPersist = true
        options.logger.warn(
          `session delete: billion-context purge queue not persisted: ${messageOf(error)}`,
        )
      }
    }
  }

  const load = (): PurgeQueueEntry[] => {
    let parsed: unknown
    try {
      parsed = JSON.parse(readFileSync(options.filePath, 'utf8'))
    } catch (error) {
      if (!isMissingFile(error) && !warnedCorrupt) {
        warnedCorrupt = true
        options.logger.warn(
          `session delete: billion-context purge queue unreadable: ${messageOf(error)}`,
        )
      }
      return []
    }
    const versioned = parsed as { readonly version?: unknown, readonly entries?: unknown }
    if (versioned.version !== BILI_PURGE_FILE_VERSION || !Array.isArray(versioned.entries)) {
      if (!warnedCorrupt) {
        warnedCorrupt = true
        options.logger.warn('session delete: billion-context purge queue has an unknown shape')
      }
      return []
    }
    return versioned.entries.flatMap((item): PurgeQueueEntry[] => {
      if (typeof item !== 'object' || item === null) return []
      const candidate = item as Record<string, unknown>
      if (typeof candidate.id !== 'string'
        || typeof candidate.enqueuedAt !== 'number'
        || typeof candidate.attempts !== 'number') return []
      return [{ id: candidate.id, enqueuedAt: candidate.enqueuedAt, attempts: candidate.attempts }]
    })
  }

  const drain = async (): Promise<number> => {
    if (entries.length === 0) return 0
    running = true
    const startedAt = now()
    let purged = 0
    const failed: { readonly id: string, readonly attempts: number }[] = []
    // Snapshot: an id enqueued while this pass runs waits for the next tick.
    const pending = [...entries]
    const pendingIds = new Set(pending.map(entry => entry.id))
    const kept: PurgeQueueEntry[] = []
    try {
      persist()
      for (let index = 0; index < pending.length; index += 1) {
        const entry = pending[index]!
        if (now() - startedAt > budgetMs) {
          kept.push(...pending.slice(index))
          options.logger.warn(
            `session delete: billion-context purge stopped at its ${budgetMs} ms budget; `
            + `${kept.length} session(s) left`,
          )
          break
        }
        let outcome: PurgeOutcome
        try {
          outcome = await options.attempt(entry.id)
        } catch {
          outcome = 'failed'
        }
        if (outcome === 'failed') {
          failed.push({ id: entry.id, attempts: entry.attempts + 1 })
          kept.push({ ...entry, attempts: entry.attempts + 1 })
          continue
        }
        if (outcome === 'purged') purged += 1
      }
      // Keep ids enqueued during the pass; `kept` already carries the pending
      // entries that failed or were left by the budget.
      entries = [...kept, ...entries.filter(entry => !pendingIds.has(entry.id))]
    } finally {
      running = false
      persist()
    }
    if (failed.length > 0) {
      options.logger.warn(
        'session delete: billion-context purge failed for: '
        + failed.map(item => `session "${item.id}" (attempt ${item.attempts})`).join(', ')
        + '; will retry',
      )
    }
    if (purged > 0) {
      options.logger.info(`billion-context purge: removed ${purged} session(s)`)
    }
    return purged
  }

  const runNow = (): Promise<number> => {
    if (pass !== undefined) return pass
    pass = drain().finally(() => { pass = undefined })
    return pass
  }

  return {
    enqueue(sessionIds) {
      const known = new Set(entries.map(entry => entry.id))
      const fresh = sessionIds.filter((id) => {
        if (known.has(id)) return false
        known.add(id)
        return true
      })
      if (fresh.length === 0) return 0
      const enqueuedAt = now()
      for (const id of fresh) entries.push({ id, enqueuedAt, attempts: 0 })
      persist()
      void runNow()
      return fresh.length
    },
    status() {
      return { entries: entries.map(entry => ({ ...entry })), running }
    },
    runNow,
    start() {
      if (interval !== undefined) return
      entries = load()
      interval = setInterval(() => {
        if (entries.length > 0 && pass === undefined) void runNow()
      }, intervalMs)
    },
    stop() {
      if (interval !== undefined) clearInterval(interval)
      interval = undefined
    },
  }
}

function isMissingFile(error: unknown): boolean {
  return typeof error === 'object' && error !== null && Reflect.get(error, 'code') === 'ENOENT'
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
