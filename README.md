# AIUsage

See where your coding agents use tokens. AIUsage reads local logs from Claude Code, Codex and other supported agents. Pick a day on the chart to explore usage by agent, model, project and session. Your logs stay on your machine.

[GitHub](https://github.com/abubakkariiui/aiusage-local) · [npm](https://www.npmjs.com/package/aiusage-local) · [Report an issue](https://github.com/abubakkariiui/aiusage-local/issues) · [MIT license](https://github.com/abubakkariiui/aiusage-local/blob/main/LICENSE)

![AIUsage dashboard with 30 days of demo data, daily costs by coding agent and a ranked project table](https://raw.githubusercontent.com/abubakkariiui/aiusage-local/main/docs/overview.png)

*Demo data. Dollar amounts estimate API costs. Subscription charges and remaining quotas are separate.*

## Quick start

Use **Node.js 24 or later** and npm. Run the dashboard without adding a dependency to your project. No account, API key or separate database setup is needed.

```sh
npx aiusage-local
```

To try sample data without reading your own logs, run `npx aiusage-local --demo`. For a global installation, run `npm install -g aiusage-local` and then run `aiusage` from any folder.

## Explore your usage

- Switch between tokens and estimated costs to compare agents over the same dates.
- Open a project to see the models it used and a breakdown of input, output, cache reads and cache writes.
- Set daily, weekly or monthly spending alerts. Export filtered reports as CSV or save a **Wrapped** recap as a PNG.

Choose **All time** next to **90D** for every date in the available logs. Agent and model filters still apply. For histories longer than 120 days, select a monthly bar to open its daily breakdown. The dashboard omits prior-period comparisons in All time. CSV exports include the complete filtered history.

## Desktop, VS Code and CLI sessions

Live and Sessions show the client recorded by the agent. Search Sessions for **Desktop**, **VS Code** or **CLI** to find a specific client. Claude Code and Codex can share their session directories across clients. A resumed session can list multiple clients and counts once in total usage. Client labels describe the session history and may be unavailable.

On Windows, run `npx aiusage-local@latest` under the same account as the extensions. Open **Settings → Source detection** to check log counts. The initial dashboard covers 30 days. Choose **All time** to include older history and undated sessions.

| Extension | Local usage files |
| --- | --- |
| Codex | `%USERPROFILE%\.codex\sessions` and `%USERPROFILE%\.codex\archived_sessions`, including compressed `.jsonl.zst` files |
| Claude Code | `%USERPROFILE%\.claude\projects` and the Claude XDG projects directory |
| Cline | `%APPDATA%\Code\User\globalStorage\saoudrizwan.claude-dev\tasks` or the equivalent under `Code - Insiders` |

When the terminal's `HOME` differs from `USERPROFILE`, AIUsage checks both for Codex and Claude Code. Explicit `CODEX_HOME`, `CLAUDE_CONFIG_DIR` and `CLINE_DATA_DIR` values replace the defaults for their respective agents. Each accepts a comma-separated list. Point them at the same directories used by your extensions. For WSL, SSH or containers, run the dashboard where the logs are stored.

If usage looks low, stop the dashboard and run `npx aiusage-local@latest doctor`. Check `logFiles`, each agent's token total, `undatedSessions` and `missingPrices`. The compressed and archived counts are subsets of Codex logs and may overlap. A file may contain no usage records. Models without offline prices still count toward tokens. The cost chart includes only known prices.

AIUsage reads local usage records. It cannot recover deleted logs, cloud-only sessions or activity that an extension never wrote to a supported format. VS Code and Insiders Copilot Chat records with explicit prompt and output usage are read from workspace chatSessions and emptyWindowChatSessions. Repeated request IDs and session IDs already covered by native Copilot records are skipped. When cache details are missing, estimates treat prompt tokens as uncached. VS Code Chat files are checked on manual and periodic refresh.

AIUsage also reads Cline tasks, Copilot session-state events, OpenCode SQLite messages and Gemini CLI chat records under `~/.gemini/tmp`. OpenCode reasoning tokens contribute to the recorded model. Explicitly free models with recorded zero costs are shown as zero.

## Run from this checkout

```sh
npm ci
npm run build
node dist/cli.js --demo
node dist/cli.js
```

Run one server command at a time. The demo is isolated in memory. The ordinary command reads supported local usage and persists aggregates. The server opens the default browser and prints its actual loopback URL. It prefers 4567 and asks the OS for another port if needed. An explicit busy port fails with recovery instructions. Use `--port 0` for a random port. In PowerShell use `npm.cmd` if script execution policy prevents running npm.ps1.

**O** opens the dashboard, **R** refreshes, **Q** quits. Ctrl+C and SIGTERM also close the server. Click a stacked bar to select a day. Select an agent in the legend, then a model to inspect applicable sessions. Back restores the filters. Ctrl/Cmd+K finds a page. The 365-day activity grid honors agent and model filters independently of the date window. Click a cell to change the window. Exports follow report filters, table search and sort across all pages.

## Verify and install a local archive

Build and inspect the exact local package. Run the verifier from the checkout. It installs the tarball and production dependencies in a fresh system temporary directory, launches from a different directory with isolated synthetic homes, and checks the generated bin shim, reports, assets, deep links, APIs and shutdown. It leaves temporary fixture directories for inspection.

```sh
npm run pack:local
tar -tvf aiusage-local-0.3.1.tgz
npm run verify:pack
```

`npm pack` by itself runs the production build via prepack. The local packaging script also normalizes the Unix executable bit in a Windows-created archive and prints the final SHA-256. Only runtime output, package metadata, README, licensing and notices belong in the archive. The screenshots live in the checkout.

### Windows PowerShell

From the checkout after verification, install into a fresh folder.

```powershell
$archive = (Resolve-Path .\aiusage-local-0.3.1.tgz).Path
$folder = Join-Path $env:TEMP ("aiusage-" + [guid]::NewGuid())
New-Item -ItemType Directory -Path $folder | Out-Null
Set-Location $folder
npm.cmd init -y
npm.cmd install --omit=dev $archive
.\node_modules\.bin\aiusage.cmd --demo --no-open
```

### macOS and Linux

```sh
archive="$PWD/aiusage-local-0.3.1.tgz"
cd "$(mktemp -d)"
npm init -y
npm install --omit=dev "$archive"
./node_modules/.bin/aiusage --demo --no-open
```

After quitting, use the same installed executable without `--demo` to view local usage. No global ccusage, Vite, tsx, login or API key is needed.

## CLI reference

The examples below use the installed executable name. In a checkout, replace `aiusage` with `node dist/cli.js`.

```sh
aiusage
aiusage --demo --no-open --port 8080
aiusage --offline --provider codex
aiusage daily
aiusage monthly --json
aiusage --json
aiusage export --csv
aiusage doctor
aiusage reindex
aiusage --help
```

Daily and monthly reports, JSON, CSV, doctor and reindex run a single refresh and exit. Diagnostics go to stderr. JSON output includes full-precision token and cost fields. Doctor reports local reader and source statistics. Reindex replaces the saved snapshot. Stop an existing writer before using the same analytics home for a command. The provider option scopes displayed usage, reports and exports. Indexing and budget thresholds remain installation-wide. Browser preferences are local to the analytics home.

## Data and coverage

- AIUsage reads local files directly. The npm package includes the compiled server and browser assets and has zero runtime npm dependencies. Building from source still requires development dependencies. Only development tests and `npm run compare` use ccusage to compare local reports.
- The scanner caches normalized Claude and Codex records in SQLite. When a plain log grows and boundary checks pass, it resumes after the last complete line. Replaced, truncated or changed compressed logs are read again.
- Claude Code uses `~/.claude/projects`, the Claude XDG location and `CLAUDE_CONFIG_DIR`. Nested subagent logs contribute dates to their parent session. Codex uses `sessions` and `archived_sessions` under `~/.codex` or `CODEX_HOME`. Active files take priority over matching archived copies. Within each directory, plain files take priority over compressed copies. Prefer absolute overrides.
- File watches cover Claude Code, Codex and Cline extension tasks in VS Code and VS Code Insiders. AIUsage uses observed usage dates and hashed session keys. Project names come from local workspace and working-directory basenames. Ambiguous or unavailable projects remain unknown. Other agents may need a manual refresh or full reconciliation.
- Multi-day session costs are never split by assumption. For sessions that cross a date boundary, the dashboard reads the selected dates from the local usage index. Session and project totals include only usage within that range. If no breakdown is available, the session appears separately. All time includes undated sessions, which are excluded from date-specific reports. Missing metadata can therefore make project totals lower than daily usage. The Live page shows last activity and changes between snapshots. It has no per-request stream or inferred token rate.
- All date labels use the server's local calendar. Weeks begin Monday. Today and the current month are incomplete. Comparisons use the immediately preceding equal number of calendar days. A zero baseline shows New or a dash. In a custom range, choose 1–1,096 days. Wrapped uses a full month or calendar year and ranks by tokens. Its PNG is generated locally without paths, project labels or session IDs.
- When an agent reports more tokens than the available model detail accounts for, the difference appears as **Unattributed** in the daily model breakdown. This preserves the reported total without assigning those tokens to a specific model. A blank CSV cost with price `included` means the reported costs are already counted. Single-model sessions retain their own reported totals, so session and daily model attribution can differ.
- Reported totals take precedence. The unified categories are uncached input, output, cache creation and cache reads. Reasoning is already included in output. Cache utilization is reads divided by input plus reads plus cache creation. Stored USD is used when reported, with bundled pricing estimates elsewhere. Estimates can differ from previous versions due to tier, context length and cache pricing. Missing rates leave costs unknown. Partial totals show only known costs. These are API equivalents and do not indicate subscription charges or remaining quota.
- Daily, weekly and monthly alerts fire at most once per local period. Notifications require explicit permission and an open dashboard. The monthly comparison divides this month's API-equivalent usage across agents by the entered monthly subscription price. A zero limit disables the corresponding threshold.

### Custom pricing

Create `pricing.json` beside `usage.db` and rescan. Each row lists USD per million tokens in order of uncached input, output, cache reads and cache writes. For example, a custom model could use the following rates.

```json
[{"model":"my-model","from":"2026-01-01","tier":"standard","rates":[2,10,0.2,2.5]}]
```

Both `from` and `tier` are optional. The newest applicable date wins. Custom rates replace bundled estimates including multipliers. Recorded costs take precedence.

## Privacy, refresh and deletion

The server binds only to 127.0.0.1. Host and Origin are checked and mutations require a per-launch same-origin token. Browser assets, Inter fonts and icons ship locally. No external dashboard requests, tracking or uploads are required. Keep access to your user account and browser private. Other software running as you can access your local files and loopback services.

SQLite stores a versioned snapshot, source labels, last sync, preferences, aliases, budget thresholds and alert history at `~/.aiusage/usage.db`. Set `AIUSAGE_HOME` to use another directory. Source logs are read locally. Prompts, replies, raw records and full source paths are excluded from the database and API. Project basenames and aliases are visible in project reports and their CSV exports. Treat these exports as private. Share the reviewed Wrapped image instead. URL filters and searches can remain in browser history.

Chokidar waits for writes to settle and coalesces bursts. The scanner caches metadata by file stamp, checks for changes every minute and runs a full reconciliation about every 15 minutes when automatic refresh is enabled. A single writer replaces the normalized snapshot transactionally. The scanner skips malformed or unfinished JSON lines and displays a warning with the count. It retries changed files. Unreadable sources, inconsistent reports and empty results from damaged logs preserve the previous good snapshot. The browser reconnects via server-sent events. Settings can disable automatic refresh.

Settings → Clear analytics removes the local snapshot and aliases after confirmation. Logs, preferences and thresholds stay intact. Refresh or subsequent indexing can restore usage. To remove all app-owned state, stop the server and remove just `usage.db` and any SQLite sidecar files in the chosen analytics directory. Do not delete source directories.

## Troubleshooting

- **After upgrading** — AIUsage shows indexing progress while it rebuilds older reports that lack daily session costs. It also rechecks formatted VS Code Copilot Chat `.json` files that an earlier version may have skipped. If a cost still shows **Unknown** after sync, expand the missing prices notice to identify the model.
- **No browser** — open the exact URL printed in the terminal. Check the process is still running. A closed server shows a disconnected dashboard until the same address is reachable.
- **No rows** — check dates, provider filters, local JSONL files and directory overrides. Use Rescan or run `doctor` with the server stopped. The demo always requires `--demo`.
- **SQLite warning** Some Node 24 releases print an experimental SQLite warning on stderr.
- **Refresh failed** — allow an in-progress log write to finish, check directory permissions and retry. A skipped-line warning means readable usage is available but coverage may be incomplete. Reports have a 120-second limit and 128 MiB output cap. Only one writer may own a database at a time.
- **Large datasets** — the current implementation holds normalized snapshots in memory, parses changed metadata files and groups reports server-side. It paginates results before responding. Very large histories can increase memory use and refresh latency.

## Development and tests

```sh
npm ci
npm run typecheck
npm run lint
npm test
npm run build
npx --no-install playwright install chromium
npm run e2e
npm run pack:local
npm run verify:pack
```

For an existing Chrome installation, set `$env:CHROME_CHANNEL = 'chrome'` in PowerShell or `export CHROME_CHANNEL=chrome` on POSIX and skip the Chromium download. `node scripts/preview.mjs` refreshes demo screenshots with installed Chrome. The GitHub Actions matrix targets Windows, macOS and Linux on Node 24. No release or publishing step is configured.

The UI uses React, Tailwind, local shadcn-style Button and Dialog components built on Radix primitives, Lucide, ECharts and Motion. The CLI and server use Commander, Fastify, Zod, Chokidar and node:sqlite. See `THIRD_PARTY_NOTICES.txt` for dependency notices.
