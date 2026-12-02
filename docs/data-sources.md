# Collectors and data sources

```sh
npm run build
npm run collect:ai                       # watch loop: upload, then wait 60 s
npm run collect:codex:once -- --dry-run  # print Codex usage; no upload
npm run collect:claude:check             # print Claude Desktop usage; no upload
npm run collect:battery:check            # print Bluetooth batteries; no upload
npm run collect:health:check             # print one PC health sample; no upload
```

## PC setup

Create ignored `.env.local` with `INKPULSE_AI_INGEST_URL` and `INKPULSE_AI_INGEST_TOKEN` (distinct from
the display token); see [.env.example](../.env.example). For the Windows sign-in task, see
[deployment](deployment.md#collector). Batteries and AFK detection need native Windows; Codex also works on WSL/Linux.

Only normalized summaries leave the PC: no credentials, account IDs, device names or addresses, conversations,
or logs. Pages show UTC until an AI report supplies the PC timezone.

Compatibility: `collect:codex` and `collect:codex:once` are aliases; legacy `INKPULSE_CODEX_INGEST_*`
variables still work; an ingest URL ending in `/api/v1/metrics` maps to the `/codex` route.

## Sources

| Source | Reads | Notes |
| --- | --- | --- |
| Codex | Local App Server via the CLI sign-in | Percentages, window lengths, reset times |
| Claude Desktop | `plan-usage-history.json` v2 (`t`, `u.fh`, `u.sd`, `u.xu`) | Newest sample only; no reset times |
| Batteries | Windows Hands-Free HF/AG device properties | Connected devices only |
| PC health | Windows PDH counters via one long-lived hidden PowerShell | Windows only; English counter names |

Codex readings older than 180 s show `Last reading <time>`; `Live` means recent collection, not activity.

Claude Desktop samples about every 15 minutes, so faster polling can't help; its stale threshold is
30 minutes. Windows paths are auto-discovered; `INKPULSE_CLAUDE_USAGE_FILE` overrides them (macOS/Linux
paths are unverified). Multiple histories, multiple organizations, or an unknown schema are rejected,
and the server keeps its previous snapshot.

Usage credits (`u.xu`, Desktop's extra-usage utilization: percent of the monthly spend limit) are only
written on Desktop's hourly spend fetch, so they come from the newest sample that has them. Dollar
amounts never reach disk and are not shown.

## Batteries

Copy [battery.example.json](../config/battery.example.json) to ignored `config/battery.local.json` with the
exact paired Bluetooth names for any of `phone`, `watch`, `headphones`; omit the file to disable.
`INKPULSE_BATTERY_CONFIG_FILE` overrides the path. Support varies by device; Phone Link Calls can help keep
a phone connected.

Values come from Windows' cache and may be rounded; charging is not detected. On the page:

- Numbers round to 10%; values between 0 and 10 show `<10%`; ≤20% inverts the tile.
- Disconnected, collector-offline, or over-3-minute-old readings turn gray with `Last reading <time>`.
- After 48 hours the tile shows a dash and `Disconnected`.
- Battery changes never release an AFK hold.

## PC health

Part of the `collect:ai` loop: a single PowerShell helper keeps a native PDH query open, so each 60 s cycle is a
counter read (about 20 ms) with no process spawn and no WMI. Rates are averages since the previous cycle. The
first cycle after a start waits one second to prime the counters, and the helper idles at roughly 90 MB.

Sent: total CPU, context switches/s, interrupts/s, DPC %, uptime, free RAM, Memory Compression working set, and
the top three processes as `% of one core` (Task Manager's per-process figure divided by your core count is a
different number). Processes are image names only: no paths, PIDs, command lines, or user names. The
foreground app (from `GetForegroundWindow`) is flagged and never counts as a hog.

| Status | When |
| --- | --- |
| `bad` | A non-foreground process stays at or above the limit for the configured cycles |
| `warn` | Context switches stay above the limit for the configured cycles (then stay warned until they fall below the exit limit for the exit cycles), or uptime exceeds the limit |
| `ok` | Neither |

| Variable (PC `.env.local`) | Default | Meaning |
| --- | --- | --- |
| `INKPULSE_HEALTH` | on | `off` disables collection |
| `INKPULSE_HEALTH_HIDE_NAMES` | off | `on` sends no process names; the tile says `Background app` |
| `INKPULSE_HEALTH_PROCESS_PERCENT` | 80 | Percent of one core |
| `INKPULSE_HEALTH_PROCESS_CYCLES` | 3 | Consecutive cycles for a hog |
| `INKPULSE_HEALTH_SWITCHES_PER_SECOND` | 100000 | Context-switch limit |
| `INKPULSE_HEALTH_SWITCH_CYCLES` | 3 | Consecutive cycles for switches |
| `INKPULSE_HEALTH_SWITCH_EXIT_PER_SECOND` | 60000 | Switches must fall below this to clear the warning |
| `INKPULSE_HEALTH_SWITCH_EXIT_CYCLES` | 5 | Consecutive calm cycles to clear the warning |
| `INKPULSE_HEALTH_UPTIME_DAYS` | 7 | Uptime that warns |

The server (`INKPULSE_HEALTH_STALE_SECONDS`, default 180) shows a gray `Last reading <time>` tile when the
collector stops reporting. Known offenders (crosvm, bstrace, CrossDeviceService, SamsungMagicianSvc, NZXT CAM,
WmiPrvSE, dwm) get short names in `apps/server/src/health.ts`. On the page, CPU rounds to 10%, uptime shows whole
days, and an offender appears only while flagged, at 10% steps. Health changes never release an AFK hold. Localized
Windows counter names are handled by PDH's English lookup but are unverified.

## Stocks

Set 1–12 `INKPULSE_STOCK_SYMBOLS` (no default). Yahoo's unofficial chart API gives five-minute bars,
fetched every 900 s. Failed symbols keep their cached quote; `STALE` appears only after failures last
two refresh intervals. There is no fallback or authenticated provider.
