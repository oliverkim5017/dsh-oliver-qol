import type { Context } from '@deepseek-ai/cordis'
import type { PurgeQueueStatus } from './bili-purge-queue.js'

/** Authenticated route the settings row uses to read and retry the purge queue. */
export const BILI_PURGE_ROUTE_PATH = '/api/oliver-qol/session.biliPurge'

/** Host failure codes the route answers with. */
export const BILI_PURGE_CODES = {
  badRequest: 'badRequest',
  disabled: 'disabled',
  internal: 'internal',
} as const

/** The two actions the settings row may request. */
export type BiliPurgeAction = 'status' | 'retry'

/** The queue slice this route needs; `createBiliPurgeQueue` satisfies it. */
export interface BiliPurgeRouteQueue {
  status(): PurgeQueueStatus
  runNow(): Promise<number>
}

/** The connection capability the route registers on; absent outside Web compositions. */
export interface BiliPurgeConnection {
  readonly fetch: {
    register(route: {
      readonly path: string
      readonly methods: readonly ['POST']
      readonly requestBody: 'buffered'
      readonly fetch: (request: Request) => Promise<Response>
    }): () => Promise<void>
  }
}

/**
 * Register the authenticated purge-queue route when the composition has a
 * connection.
 * @param ctx - feature context.
 * @param queue - the purge queue to expose.
 */
export function registerBiliPurgeRoute(ctx: Context, queue: BiliPurgeRouteQueue | undefined): void {
  const connection = connectionOf(ctx)
  if (connection === undefined) return
  ctx.effect(() => {
    const dispose = connection.fetch.register({
      path: BILI_PURGE_ROUTE_PATH,
      methods: ['POST'],
      requestBody: 'buffered',
      fetch: request => handleBiliPurgeRequest(queue, request),
    })
    return () => { void dispose() }
  }, 'oliver-qol: billion-context purge route')
}

/**
 * Answer one settings-row request: a queue snapshot, or a retry pass whose
 * resulting snapshot is returned.
 * @param queue - the purge queue, absent when the knob is off.
 * @param request - the buffered POST request.
 * @returns the queue snapshot, or a coded failure.
 */
export async function handleBiliPurgeRequest(
  queue: BiliPurgeRouteQueue | undefined,
  request: Request,
): Promise<Response> {
  const action = await actionOf(request)
  if (action === undefined) {
    return failureResponse(BILI_PURGE_CODES.badRequest, 'action must be "status" or "retry"')
  }
  if (queue === undefined) {
    return failureResponse(BILI_PURGE_CODES.disabled, 'billion-context cleanup is disabled')
  }
  try {
    if (action === 'retry') await queue.runNow()
    return Response.json(queue.status())
  } catch {
    return failureResponse(BILI_PURGE_CODES.internal, 'billion-context retry failed')
  }
}

function failureResponse(code: string, message: string): Response {
  const status = code === BILI_PURGE_CODES.badRequest ? 400 : code === BILI_PURGE_CODES.disabled ? 409 : 500
  return Response.json({ code, message }, { status })
}

async function actionOf(request: Request): Promise<BiliPurgeAction | undefined> {
  let payload: unknown
  try {
    payload = await request.json()
  } catch {
    return undefined
  }
  if (typeof payload !== 'object' || payload === null) return undefined
  const raw: unknown = Reflect.get(payload, 'action')
  return raw === 'status' || raw === 'retry' ? raw : undefined
}

function connectionOf(ctx: Context): BiliPurgeConnection | undefined {
  const value: unknown = ctx.get('connection')
  if (typeof value !== 'object' || value === null) return undefined
  const fetch: unknown = Reflect.get(value, 'fetch')
  if (typeof fetch !== 'object' || fetch === null) return undefined
  if (typeof Reflect.get(fetch, 'register') !== 'function') return undefined
  // Shape guarded above; the call signature is the documented connection contract.
  return value as BiliPurgeConnection
}
