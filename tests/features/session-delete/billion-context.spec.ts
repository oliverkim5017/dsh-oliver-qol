import { describe, expect, it, vi } from 'vitest'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type {
  PurgeChild, PurgeSpawn,
} from '../../../src/features/session-delete/billion-context.js'
import {
  attemptBillionContextPurge, createBillionContextEnqueuer, resolveBillionContextCli,
  type AttemptDeps,
} from '../../../src/features/session-delete/billion-context.js'

const id = (raw: string): SessionId => brandString<SessionId>(raw)

interface FakeChild extends PurgeChild {
  readonly killed: string[]
}

function child(outcome: number | 'error' | 'hang', stderr = '', stdout = ''): FakeChild {
  const killed: string[] = []
  const listeners = new Map<string, ((...args: unknown[]) => void)[]>()
  const trigger = (event: string, ...args: unknown[]): void => {
    for (const listener of listeners.get(event) ?? []) listener(...args)
  }
  const fake: FakeChild = {
    killed,
    stdout: {
      resume() {},
      on(event: 'data', listener: (chunk: Buffer) => void) {
        if (event === 'data' && stdout !== '') listener(Buffer.from(stdout))
      },
    },
    stderr: {
      on(event: 'data', listener: (chunk: Buffer) => void) {
        if (event === 'data' && stderr !== '') listener(Buffer.from(stderr))
      },
    },
    on: ((event: string, listener: (...args: unknown[]) => void) => {
      listeners.set(event, [...(listeners.get(event) ?? []), listener])
    }) as PurgeChild['on'],
    kill(signal?: NodeJS.Signals) {
      killed.push(signal ?? 'SIGTERM')
      return true
    },
  }
  if (outcome === 'error') queueMicrotask(() => trigger('error', new Error('spawn ENOENT')))
  else if (outcome !== 'hang') queueMicrotask(() => trigger('close', outcome))
  return fake
}

function spawner(children: (() => FakeChild)[]): PurgeSpawn & {
  readonly calls: { argv: readonly string[], env: NodeJS.ProcessEnv }[]
} {
  const calls: { argv: readonly string[], env: NodeJS.ProcessEnv }[] = []
  const spawn: PurgeSpawn = (_nodePath, argv, env) => {
    calls.push({ argv, env })
    return (children.shift() ?? (() => child(0)))()
  }
  return Object.assign(spawn, { calls })
}

function deps(overrides: Partial<AttemptDeps> = {}): AttemptDeps {
  return {
    resolveCli: () => '/abs/bili/cli/index.mjs',
    spawn: spawner([]),
    nodePath: '/abs/electron.exe',
    ...overrides,
  }
}

describe('resolveBillionContextCli', () => {
  it('returns an explicit override without probing', () => {
    expect(resolveBillionContextCli('/custom/cli/index.mjs', { profileRoots: [] }))
      .toBe('/custom/cli/index.mjs')
  })

  it('fails with a helpful message when no install is found', () => {
    expect(() => resolveBillionContextCli('', {
      profileRoots: [],
    })).toThrow(/billionContextCliPath/)
  })

  it('resolves the package bin from an explicit profile root', () => {
    const root = mkdtempSync(join(tmpdir(), 'bili-profile-'))
    try {
      const pkgDir = join(root, 'node_modules', 'billion-context')
      mkdirSync(join(pkgDir, 'dist'), { recursive: true })
      writeFileSync(join(pkgDir, 'package.json'), JSON.stringify({ bin: './dist/index.js' }))
      writeFileSync(join(pkgDir, 'dist', 'index.js'), '')
      expect(resolveBillionContextCli('', { profileRoots: [root] }))
        .toBe(join(pkgDir, 'dist', 'index.js'))
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})

describe('attemptBillionContextPurge', () => {
  it('reports purged and passes id without a -- terminator, plus --no-vacuum and ELECTRON_RUN_AS_NODE', async () => {
    const spawn = spawner([() => child(0)])
    await expect(attemptBillionContextPurge('sess-1', deps({ spawn }))).resolves.toBe('purged')
    const call = spawn.calls[0]!
    expect(call.argv).toEqual([
      '/abs/bili/cli/index.mjs', 'sessions', 'rm', '--no-vacuum', 'sess-1',
    ])
    expect(call.env.ELECTRON_RUN_AS_NODE).toBe('1')
  })

  it('accepts the prefixed uuid session id form', async () => {
    const sessionId = 'session-dc966adc-ed15-4a38-9367-15a1852261bb'
    const spawn = spawner([() => child(0)])
    await expect(attemptBillionContextPurge(sessionId, deps({ spawn }))).resolves.toBe('purged')
    expect(spawn.calls[0]!.argv).toEqual([
      '/abs/bili/cli/index.mjs', 'sessions', 'rm', '--no-vacuum', sessionId,
    ])
  })

  it.each(['--no-vacuum', '-x', '--', 'sess 1', ''])(
    'refuses the option-like or malformed session id %j without spawning',
    async (sessionId) => {
      const spawn = spawner([])
      await expect(attemptBillionContextPurge(sessionId, deps({ spawn }))).resolves.toBe('failed')
      expect(spawn.calls).toHaveLength(0)
    },
  )

  it('treats "no session found" on stdout as absent', async () => {
    const spawn = spawner([() => child(1, '', 'no session found: sess-1\n')])
    await expect(attemptBillionContextPurge('sess-1', deps({ spawn }))).resolves.toBe('absent')
  })

  it('treats "no session found" on stderr as absent', async () => {
    const spawn = spawner([() => child(1, 'no session found: sess-1\n')])
    await expect(attemptBillionContextPurge('sess-1', deps({ spawn }))).resolves.toBe('absent')
  })

  it('keeps a bare "not found" a failure', async () => {
    const spawn = spawner([() => child(2, 'database not found\n')])
    await expect(attemptBillionContextPurge('sess-1', deps({ spawn }))).resolves.toBe('failed')
  })

  it('reports failed when the CLI cannot be resolved and never spawns', async () => {
    const spawn = spawner([])
    const failing: AttemptDeps = {
      ...deps({ spawn }),
      resolveCli: () => { throw new Error('gone') },
    }
    await expect(attemptBillionContextPurge('sess-1', failing)).resolves.toBe('failed')
    expect(spawn.calls).toHaveLength(0)
  })

  it('reports failed when the child cannot start', async () => {
    const spawn = spawner([() => child('error')])
    await expect(attemptBillionContextPurge('sess-1', deps({ spawn }))).resolves.toBe('failed')
  })

  it('kills a hung child and reports failed at the timeout', async () => {
    vi.useFakeTimers()
    try {
      const fake = child('hang')
      const promise = attemptBillionContextPurge('sess-1', deps({
        spawn: spawner([() => fake]),
        timeoutMs: 10,
      }))
      await vi.advanceTimersByTimeAsync(10)
      await expect(promise).resolves.toBe('failed')
      expect(fake.killed).toEqual(['SIGKILL'])
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('createBillionContextEnqueuer', () => {
  const logging = { warn: () => {}, info: () => {} }

  it('does nothing when the knob is off', async () => {
    const sink = { enqueue: vi.fn() }
    const hook = createBillionContextEnqueuer(
      { removeBillionContextSessions: false, billionContextCliPath: '/abs/bili' },
      logging,
      sink,
      { resolveCli: () => { throw new Error('should not probe') } },
    )
    await expect(hook([id('a')])).resolves.toBe(0)
    expect(sink.enqueue).not.toHaveBeenCalled()
  })

  it('warns once when the CLI is unavailable and enqueues nothing', async () => {
    const warns: string[] = []
    const sink = { enqueue: vi.fn() }
    const hook = createBillionContextEnqueuer(
      { removeBillionContextSessions: true, billionContextCliPath: '' },
      { warn: message => { warns.push(message) } },
      sink,
      { resolveCli: () => { throw new Error('gone') } },
    )
    await expect(hook([id('a')])).resolves.toBe(0)
    await expect(hook([id('b')])).resolves.toBe(0)
    expect(warns).toEqual(['session delete: billion-context purge unavailable: gone'])
    expect(sink.enqueue).not.toHaveBeenCalled()
  })

  it('enqueues the usable ids and returns the queue count', async () => {
    const sink = { enqueue: vi.fn((_ids: readonly string[]) => 1) }
    const hook = createBillionContextEnqueuer(
      { removeBillionContextSessions: true, billionContextCliPath: '/abs/bili' },
      logging,
      sink,
      { resolveCli: () => '/abs/bili/cli/index.mjs' },
    )
    await expect(hook([id('a'), id('b')])).resolves.toBe(1)
    expect(sink.enqueue).toHaveBeenCalledWith(['a', 'b'])
  })
})
