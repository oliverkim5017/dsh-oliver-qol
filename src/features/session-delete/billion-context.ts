import { spawn as nodeSpawn } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { dshHomePath } from '@deepseek-ai/dsh-home-paths'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { ResolvedSessionDeleteConfig } from './config.js'

/** Per-session wall clock budget for one `bili sessions rm` child. */
export const BILLION_CONTEXT_PURGE_TIMEOUT_MS = 30_000

/** The slice of a spawned child the purge needs. Node's ChildProcess satisfies it. */
export interface PurgeChild {
  readonly stdout?: { on(event: 'data', listener: (chunk: Buffer) => void): void, resume(): void }
  readonly stderr?: { on(event: 'data', listener: (chunk: Buffer) => void): void }
  on(event: 'error', listener: (error: Error) => void): void
  on(event: 'close', listener: (code: number | null) => void): void
  kill(signal?: NodeJS.Signals): boolean
}

/** Launch one child process; injectable so tests never spawn anything. */
export type PurgeSpawn = (
  nodePath: string,
  argv: readonly string[],
  env: NodeJS.ProcessEnv,
) => PurgeChild

/** Outcome of one reference attempt against the session's compressed state. */
export type PurgeOutcome = 'purged' | 'absent' | 'failed'

/** Everything one purge attempt reads from the host. */
export interface AttemptDeps {
  /** Resolve the billion-context CLI; may throw when no install is found. */
  readonly resolveCli: () => string
  readonly spawn: PurgeSpawn
  /** Node-compatible binary used to run the CLI (Electron with the flag). */
  readonly nodePath: string
  /** Per-session timeout; tests shrink it. */
  readonly timeoutMs?: number
}

/** Launch the billion-context CLI with Node's env, never through a shell. */
export function spawnBillionContext(
  nodePath: string,
  argv: readonly string[],
  env: NodeJS.ProcessEnv,
): PurgeChild {
  return nodeSpawn(nodePath, argv as string[], {
    env,
    shell: false,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  }) as unknown as PurgeChild
}

/**
 * Locate the billion-context CLI (`cli/index.mjs`) for one deployment.
 * Profiles are probed through Node's own resolution so pnpm links and
 * TZ-less paths are handled by the runtime, not by string globbing.
 * @param override - explicit `billionContextCliPath`, wins when set.
 * @param options - test seams.
 * @returns the absolute path of the CLI entry.
 * @throws when no install exists and no override was given.
 */
export function resolveBillionContextCli(
  override: string,
  options: {
    readonly profileRoots?: readonly string[]
    readonly exists?: (path: string) => boolean
  } = {},
): string {
  if (override !== '') return override
  const exists = options.exists ?? existsSync
  const profileRoots = options.profileRoots ?? [
    dshHomePath('profiles/web'), dshHomePath('profiles/desktop'),
  ]
  for (const profileRoot of profileRoots) {
    const cli = probeProfile(profileRoot, exists)
    if (cli !== undefined) return cli
  }
  try {
    const packagePath = createRequire(import.meta.url).resolve('billion-context/package.json')
    const cli = cliFromPackagePath(packagePath, exists)
    if (cli !== undefined) return cli
  } catch {
    // No sibling install next to this plugin either; fall through to the hint.
  }
  throw new Error(
    'billion-context CLI not found; set session-delete config billionContextCliPath '
    + 'to <profile>/node_modules/billion-context/dist/index.js',
  )
}

function probeProfile(
  profileRoot: string,
  exists: (path: string) => boolean,
): string | undefined {
  try {
    const packagePath = createRequire(join(profileRoot, 'package.json'))
      .resolve('billion-context/package.json')
    return cliFromPackagePath(packagePath, exists)
  } catch {
    return undefined
  }
}

function cliFromPackagePath(
  packagePath: string,
  exists: (path: string) => boolean,
): string | undefined {
  try {
    const manifest = JSON.parse(readFileSync(packagePath, 'utf8')) as {
      readonly bin?: string | { readonly bili?: string }
    }
    const bin = typeof manifest.bin === 'string'
      ? manifest.bin
      : manifest.bin?.bili ?? 'cli/index.mjs'
    const candidate = resolve(dirname(packagePath), bin)
    return exists(candidate) ? candidate : undefined
  } catch {
    return undefined
  }
}

/**
 * Try to remove one session's compressed state. Never throws: a missing CLI,
 * a failed spawn and a failed child all map to `'failed'` so the caller's
 * queue can retry later.
 * @param sessionId - the deleted session's id.
 * @param deps - CLI resolution, spawn, clock and timeout.
 * @returns `'purged'` on exit 0, `'absent'` when the CLI has no such session,
 *   `'failed'` for anything else.
 */
export async function attemptBillionContextPurge(
  sessionId: string,
  deps: AttemptDeps,
): Promise<PurgeOutcome> {
  // The CLI has no `--` terminator and parses any leading `-` as an option, so
  // a tampered queue entry must never reach it as a positional argument.
  if (!SAFE_SESSION_ID.test(sessionId)) return 'failed'
  let cli: string
  try {
    cli = deps.resolveCli()
  } catch {
    return 'failed'
  }
  return runPurgeChild(sessionId, cli, deps)
}

function runPurgeChild(
  sessionId: string,
  cli: string,
  deps: AttemptDeps,
): Promise<PurgeOutcome> {
  const timeoutMs = deps.timeoutMs ?? BILLION_CONTEXT_PURGE_TIMEOUT_MS
  return new Promise(resolvePromise => {
    let child: PurgeChild
    try {
      child = deps.spawn(
        deps.nodePath,
        [cli, 'sessions', 'rm', '--no-vacuum', sessionId],
        { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
      )
    } catch {
      resolvePromise('failed')
      return
    }
    let stdout = ''
    let stderr = ''
    child.stdout?.on('data', chunk => { stdout = appendCapped(stdout, chunk.toString()) })
    child.stdout?.resume()
    child.stderr?.on('data', chunk => { stderr = appendCapped(stderr, chunk.toString()) })
    let settled = false
    const finish = (outcome: PurgeOutcome): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolvePromise(outcome)
    }
    const timer = setTimeout(() => {
      try {
        child.kill('SIGKILL')
      } catch {
        // The child may have exited between the timeout firing and the kill.
      }
      finish('failed')
    }, timeoutMs)
    child.on('error', () => finish('failed'))
    child.on('close', code => {
      if (code === 0) return finish('purged')
      if (/no session found/i.test(`${stdout}\n${stderr}`)) return finish('absent')
      finish('failed')
    })
  })
}

/** Session ids that are safe as a bare positional argument (never option-like). */
const SAFE_SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9._-]*$/

/** Cap on captured child output; an absent session is a single short line. */
const BILLION_CONTEXT_MAX_OUTPUT_CHARS = 64 * 1024

/**
 * Append a chunk while keeping the accumulated text bounded.
 * @param current - text captured so far.
 * @param chunk - the new chunk, already decoded.
 * @returns the text after the chunk, capped.
 */
function appendCapped(current: string, chunk: string): string {
  if (current.length >= BILLION_CONTEXT_MAX_OUTPUT_CHARS) return current
  return current + chunk.slice(0, BILLION_CONTEXT_MAX_OUTPUT_CHARS - current.length)
}

/** The queue surface the delete pipeline enqueues into. */
export interface PurgeEnqueueSink {
  /** Append ids and return how many were not already queued. */
  enqueue(sessionIds: readonly string[]): number
}

/**
 * Create the `ReferencedStateDeps.enqueueCompressedSessions` hook for one
 * composition. Mounted unconditionally: the knob decides whether it acts, a
 * missing CLI is a single warning, and a delete never fails on purge trouble.
 * @param config - resolved session-delete config.
 * @param logger - diagnostics sink.
 * @param sink - the durable queue.
 * @param options - test seams; production passes none.
 * @returns the hook the delete pipeline calls after the logs are gone.
 */
export function createBillionContextEnqueuer(
  config: Pick<ResolvedSessionDeleteConfig,
    'removeBillionContextSessions' | 'billionContextCliPath'>,
  logger: { warn(message: string): void },
  sink: PurgeEnqueueSink,
  options: { readonly resolveCli?: () => string } = {},
): (sessionIds: readonly SessionId[]) => Promise<number> {
  if (!config.removeBillionContextSessions) return async () => 0
  const resolveCli = options.resolveCli
    ?? (() => resolveBillionContextCli(config.billionContextCliPath))
  let warnedCliMissing = false
  return async sessionIds => {
    try {
      resolveCli()
    } catch (error) {
      if (!warnedCliMissing) {
        warnedCliMissing = true
        logger.warn(`session delete: billion-context purge unavailable: ${messageOf(error)}`)
      }
      return 0
    }
    return sink.enqueue(sessionIds.map(String))
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
