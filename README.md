# dsh-oliver-qol

Personal quality-of-life features for the [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) (dsh), bundled as one plugin. Each feature lives in its own module under `src/features/`, carries its own locale namespace and tests (plus a config section or route prefix where it needs one), and never imports another feature.

| Feature | State | What it does |
|---|---|---|
| `session-delete` | implemented | Permanently deletes a stored session (log, projection cache, workspace accounting, orphaned `.agent-teams` state, task-board execution references) from the session row menu, cascading into its subagent child sessions |
| `extend-settings` | implemented | Adds an **Extend settings** tab (last) to the settings page; it declares the `settings.extend-settings.item` list slot that setting rows register into. This plugin registers one row into that slot (the billion-context cleanup queue); the tab shows its empty-state text only when no row is registered |

## Compatibility

Built against dsh `0.2.0-rc.2`. dsh APIs are pre-stable, so the manifest declares open-ended floors (`>=0.2.0-rc.2`) instead of pins: a dsh upgrade must not silently drop the bundle, and a real API break surfaces as an error to fix rather than as a plugin that vanished.

## Install

The plugin is a dsh bundle: its `package.json` declares `dsh.bundle` (host half) and `dsh.client` (browser half).

```bat
:: from npm (the supported path — the published tarball already contains lib/)
dsh plugin --profile web add dsh-oliver-qol

:: from a local checkout (development loop)
dsh plugin --profile web add link:D:\2Code\dsh-oliver-qol
```

Install it as an **npm package**, never as a `github:` dependency. A git install fetches source, so pnpm rebuilds it on every install, needs a working `pnpm` on `PATH`, needs an `allowBuilds` entry keyed by the exact commit URL, and leaves the lockfile pinned to the old commit — enough to make the plugin manager report a failure even though the install succeeded. The published package ships `lib/`, so none of that applies. See [docs/DISTRIBUTION.md](docs/DISTRIBUTION.md) for the full evidence.

Restart dsh after adding, updating, or removing the plugin. The bundle patch (`cordis.patch.yml`) mounts one row (`id: oliver-qol`, `name: dsh-oliver-qol`).

## Release

```bat
npm version minor   :: patch | minor | major
npm publish         :: prepublishOnly rebuilds lib/ and runs the tests
```

`lib/` is gitignored and built at publish time; it is **not** committed.

## Configuration

```yaml
- id: oliver-qol
  config:
    sessionDelete:
      sessionsRoot: <path>          # default: dshHomePath('sessions')
      quiescenceTimeoutMs: 15000    # default: 15000
      quiescencePollMs: 200         # default: 200
      removeOrphanedTeamState: true # default: true
      pruneTaskBoardReferences: true # default: true
      taskBoardLedgerPath: <path>   # default: dshHomePath('task-board', 'ledger-v2.json')
      removeBillionContextSessions: true # default: true
      billionContextCliPath: <path> # default: auto-detect from the profiles
```

`sessionDelete.sessionsRoot` must match the `root` of the profile's `session-persistence-jsonl` row (`$DSH_HOME/sessions` by default). If a deployment moves that root, set both.

`removeOrphanedTeamState` and `pruneTaskBoardReferences` clean the two pieces of state that only *reference* a session, after its log is gone. Both are best-effort: a failure is warned and skipped, never surfaced as a failed delete, because the session the user asked to delete is already deleted.

`removeBillionContextSessions` does the same for the [billion-context](https://github.com/ranxianglei/billion-context) plugin's compressed data: after the logs are gone, the delete enqueues the removed session ids (children included) and a queue worker runs `bili sessions rm <id> --no-vacuum` for them, retrying every 60s until the CLI reports the session removed or absent (`no session found`). The queue lives at `$DSH_HOME/session-delete/bili-purge-queue.json` and survives restarts; a failed id stays queued, gets `attempts + 1`, and is reported while the pass continues with the next id. Only that plugin's per-session files, index rows and CAS entries are touched; its own unseen-session GC (`~/memory/billion-context.json` → `sessions.gc`, off by default, never deletes compressed data) is left alone. `billionContextCliPath` overrides the auto-detected CLI (default: the `bin` of a `billion-context` install resolved from the active `web`/`desktop` profiles, then from this plugin's own module path, e.g. `<profile>/node_modules/billion-context/dist/index.js`); turn the knob off if billion-context is not installed or its ids do not belong to this harness. Turning the knob off stops retries; the Extend settings row stays visible and shows the queue as disabled. The persisted queue is left untouched.

**Extend settings** carries one row for that queue: it shows the pending count (or "no sessions waiting"), a manual retry button that runs a pass immediately, and a warning after an id has failed more than 5 attempts.

- **AgentTeams** keeps `<workspace>/.agent-teams/<teamId>/` (`team.json` + member inboxes) under the directory the session ran in. When the delete removes a team's `captainSessionId`, that team can never be resumed — the plugin treats the captain as its only owner key — so the directory is removed. A team that lost only a *member* while its captain lives may still be running or resumable, so it is **reported, not edited**: rewriting `team.json` from here would race the plugin for a team it still owns.
- **Task board** keeps `$DSH_HOME/task-board/ledger-v2.json`, and every card's `executions[]` entry pins the session that performed it. Only those dangling records are dropped. Cards, columns, prompts, schedules and open executions (`endedAt` absent) are never touched, and an unknown `schemaVersion` is refused rather than pattern-matched. The replace is optimistic — the file is re-read immediately before the write, and any concurrent change aborts the pass — so losing one cleanup pass is possible and harmless; clobbering the board's newest state is not.

## Development

```sh
pnpm install
pnpm test          # vitest
pnpm typecheck     # tsc, no emit
pnpm lint          # oxlint
pnpm build         # tsc host half -> lib/, esbuild browser half -> lib/client.js
```

`lib/` is not committed. The client bundle is one CJS artifact wrapped in `window.__ModuleLoader__.load({ id: 'dsh-oliver-qol', factory })`; platform modules (`react`, `react/jsx-runtime`, `@deepseek-ai/dsh-client-ui-primitives`, `@deepseek-ai/dsh-client-store`) stay external and resolve through the injected `require`.

Adding a feature: create `src/features/<name>/` (with its own `client/` half when it has UI), then add one line to `src/features/index.ts` and one to `src/client/index.ts`. A client-only feature skips `src/features/index.ts` and adds only its client line. A setting row registers one entry into the `settings.extend-settings.item` slot declared by `extend-settings` — the slot key (and nothing else) is the contract between the hub and the row. Keep features independent — share code only through a `src/shared/` module that at least two features actually use.

## Manual acceptance (needs a dsh restart)

After `dsh plugin --profile web add link:...` and a restart of `dsh web`:

1. Open a session's "..." menu — `Delete session` sits below `Archive session`, in red.
2. Delete a plain session: confirm, then check the row disappears and `$DSH_HOME/sessions/<project>/<id>/` is gone.
3. Delete a session that spawned subagents: the dialog names the child count; confirm the child directories and their `session_projcache` rows are gone.
4. Delete the session that is currently open: it is stopped and released first; expect the conversation view to clear.
5. Delete an archived session from the archived filter.
6. Check `$DSH_HOME/storages/session_projcache` no longer holds rows for the deleted ids, and that workspace accounting (`$DSH_HOME/storages/workspace.json`) dropped them.
6a. Delete the captain of a team that ran in a workspace: `<workspace>/.agent-teams/<teamId>/` is gone. Delete only one member and keep the captain: the directory stays and the log carries one `team <teamId>: member session(s) deleted but the captain lives` warning.
6b. Delete a session that the task board ran: its card in `$DSH_HOME/task-board/ledger-v2.json` keeps its title, column, prompt and schedule, while the `executions[]` entry whose `sessionId` matched is gone. A card with a still-running execution keeps that record.
7. Open Settings and select **Extend settings** (last tab): the tab renders and shows the billion-context cleanup row (disabled while `removeBillionContextSessions` is off).
8. Delete a session with `removeBillionContextSessions` on: the Extend settings tab shows one queued id until `bili sessions rm` succeeds; the retry button runs a pass immediately. Seed `$DSH_HOME/session-delete/bili-purge-queue.json` with an id whose `attempts` exceeds 5, then restart or toggle the knob to load it (the queue reads the file once at startup; it may drain the fake id within seconds — seed an id the CLI cannot resolve to keep it queued) and reopen Extend settings to see the warning banner; delete the file afterwards.

## Known limitations

- Deletion is permanent; there is no undo. Use archive for reversible hiding.
- A session written by another dsh process at the same time fails loudly (`session-delete/busy`) on Windows file locks; retry after that process stops.
- Deleting the currently open session relies on the shipped archive-driven release of the main view; if the client does not release it in time, the request answers `busy` and can be retried.
- The JSONL storage layout (project directory + encoded session segment) is the only format coupling; it lives in `src/features/session-delete/jsonl-layout.ts` and `removal.ts` and must be re-checked on dsh upgrades.
- The two reference cleanups couple to *other plugins'* on-disk layouts, both isolated in their own module and both re-checkable on their plugin's upgrades: `.agent-teams/<teamId>/team.json` (`team-state.ts`) and `task-board/ledger-v2.json` schema 6 (`task-board.ts`). Neither plugin is a dependency — a missing directory, an unknown schema, or an unparsable file leaves the delete behaving exactly as before.
- Task-board pruning is optimistic, not locked: if the board writes between the planning read and the replace, that pass is skipped (`changed`) and the stale references survive until the next delete. There is no retry loop on purpose.
