import { createHash } from "node:crypto";
import sharp from "sharp";
import { DISPLAY_HEIGHT, DISPLAY_PAGE_IDS, DISPLAY_WIDTH, type DisplayPageId } from "../../../packages/contracts/src/display.js";
import type { CodexUsageWindow } from "../../../packages/contracts/src/codex.js";
import type { DashboardData, StockQuote, CodexUsage } from "./data.js";
import { BATTERY_DEVICE_IDS } from "../../../packages/contracts/src/battery.js";
import { healthTile, type HealthTile } from "./health.js";

export interface RenderedPage {
  id: DisplayPageId;
  title: string;
  png: Buffer;
  version: `sha256:${string}`;
  updatedAt: string;
}

export interface RenderedPageSet {
  generatedAt: string;
  pages: Map<DisplayPageId, RenderedPage>;
}

// Editorial grid: 28px margins, 72px header, 40px footer, four 174px columns on a 190px pitch.
const ink = "#000000";
const gray = "#555555";
const light = "#aaaaaa";

export async function renderPageSet(data: DashboardData): Promise<RenderedPageSet> {
  const definitions: Array<{ id: DisplayPageId; title: string; svg: string }> = [
    { id: "overview", title: "Overview", svg: renderOverview(data) },
    { id: "stocks", title: "Stocks", svg: renderStocks(data) },
  ];
  const rendered = await Promise.all(definitions.map(async ({ id, title, svg }) => {
    const png = await sharp(Buffer.from(svg)).png({ palette: true, colours: 4, dither: 0 }).toBuffer();
    return { id, title, png, version: `sha256:${createHash("sha256").update(png).digest("hex")}` as const, updatedAt: data.generatedAt };
  }));
  return { generatedAt: data.generatedAt, pages: new Map(rendered.map(page => [page.id, page])) };
}

const columnX = (index: number) => 28 + index * 190;

export function renderOverview(data: DashboardData): string {
  const tileY = 300;
  const batteryTiles = BATTERY_DEVICE_IDS.map((id, index) => {
    const x = columnX(index);
    const reading = data.battery?.devices.find(device => device.id === id);
    const raw = reading?.percent ?? null;
    const age = reading?.observedAt ? Date.parse(data.generatedAt) - Date.parse(reading.observedAt) : Infinity;
    const recent = age <= 180_000;
    const current = !!data.battery?.collectorOnline && !!reading?.connected && recent;
    const unavailable = raw === null || age >= 48 * 60 * 60_000;
    // Bucketed for display only (raw values drive thresholds); positive values under 10 never look empty.
    const value = unavailable ? null : raw < 10 && raw > 0 ? 10 : Math.round(raw / 10) * 10;
    const low = !unavailable && current && raw <= 20;
    const stale = !unavailable && !current;
    const status = raw === null ? "No reading yet"
      : unavailable ? "Disconnected" : stale ? "Last reading " + formatTimestamp(reading!.observedAt!, data.timeZone) : low ? "LOW BATTERY" : "";
    const number = value === null ? "—" : raw! > 0 && raw! < 10 ? "<10%" : value + "%";
    return `<g class="battery-tile${low ? " battery-low" : stale || unavailable ? " battery-muted" : ""}">
      ${low ? `<rect x="${x - 8}" y="${tileY - 2}" width="190" height="134" fill="${ink}"/>` : ""}
      ${deviceIcon(id, x, tileY + 6)}
      ${text(x + 32, tileY + 25, ["Phone", "Watch", "Headphones"][index]!, "device-label")}
      ${text(x - 2, tileY + 72, number, "battery-number")}
      ${value === null ? "" : batteryAccent(x, tileY + 82, value)}
      ${status ? text(x, tileY + 122, status, low ? "label" : "meta") : ""}
      </g>`;
  }).join("");
  const usage = providers(data).map(([name, report], index) => {
    const x = columnX(index * 2);
    const status = !report?.windows.length ? text(x + 364, 99, "No reading yet", "meta", "end")
      : report.collectorOnline ? text(x + 364, 99, "% LEFT", "label", "end")
      : `${text(x + 364, 88, "AS OF", "mini-sublabel", "end")}
        ${text(x + 364, 100, formatTimestamp(report.measuredAt, data.timeZone), "mini-stale", "end")}`;
    const dials = ["primary", "secondary"].map((id, i) => {
      const window = report?.windows.find(w => w.id === id);
      const cx = columnX(index * 2 + i) + 87;
      return `${dial(cx, 183, window ? remaining(window) : null)}
        ${text(cx, 247, i ? "WEEKLY" : "5-HOUR", "label", "middle")}
        ${window?.resetsAt ? text(cx, 266, "Resets " + formatReset(window.resetsAt, data.timeZone), "meta", "middle") : ""}`;
    }).join("");
    const thirdParty = name === "Gemini" ? thirdPartyChip(x, report?.thirdParty) : "";
    return `${text(x, 99, name, "overview-symbol")}
      ${status}
      ${line(x, 108, x + 364, 108, ink)}${dials}${thirdParty}`;
  }).join("");
  return documentSvg("At a glance", "overview", data,
    `${usage}
     ${line(28, 278, 772, 278, ink)}
     ${text(28, 294, "DEVICE BATTERIES", "label")}
     ${text(columnX(3), 294, "THIS PC", "label")}
     ${batteryTiles}
     ${renderHealthTile(healthTile(data), columnX(3), tileY, data.timeZone)}`,
    "AI capacity, batteries & PC health");
}

function thirdPartyChip(x: number, windows: CodexUsage["thirdParty"]): string {
  const rings = ([
    ["primary", "5H", x + 159],
    ["secondary", "WK", x + 226],
  ] as const).map(([id, label, cx]) => {
    const window = windows?.find(w => w.id === id);
    const value = window ? remaining(window) : null;
    return `${dial(cx, 92, value, { radius: 9, track: 2, bar: 4, numberClass: "", unitClass: "", dy: 0 })}
      ${text(cx + 14, 88, label, "mini-sublabel")}
      ${text(cx + 14, 100, value === null ? "—" : `${value}%`, "mini-value")}`;
  }).join("");
  return `${text(x + 92, 97, "CLAUDE", "mini-label")}${rings}`;
}

function thirdPartyValues(usage: CodexUsage | undefined): Array<number | null> {
  return (["primary", "secondary"] as const).map(id => {
    const window = usage?.thirdParty?.find(w => w.id === id);
    return window ? remaining(window) : null;
  });
}

function dial(cx: number, cy: number, value: number | null,
  size = { radius: 60, track: 4, bar: 16, numberClass: "dial-number", unitClass: "dial-unit", dy: 14 }): string {
  const { radius } = size;
  const point = (degrees: number) => {
    const angle = degrees * Math.PI / 180;
    return `${(cx + radius * Math.cos(angle)).toFixed(1)},${(cy + radius * Math.sin(angle)).toFixed(1)}`;
  };
  const arc = (sweep: number, stroke: string, width: number) =>
    `<path d="M${point(135)} A${radius} ${radius} 0 ${sweep > 180 ? 1 : 0} 1 ${point(135 + sweep)}" fill="none" stroke="${stroke}" stroke-width="${width}"/>`;
  const sweep = value === null ? 0 : 270 * Math.max(0, Math.min(100, value)) / 100;
  const number = value === null ? "—" : `${value}<tspan class="${size.unitClass}">%</tspan>`;
  return `${arc(270, light, size.track)}
    ${sweep > 0 ? arc(sweep, ink, size.bar) : ""}
    ${size.numberClass ? `<text x="${cx}" y="${cy + size.dy}" text-anchor="middle" class="${size.numberClass}">${number}</text>` : ""}`;
}

function renderHealthTile(tile: HealthTile, x: number, y: number, timeZone: string): string {
  const live = tile.state === "ok" || tile.state === "warn" || tile.state === "bad";
  const days = tile.uptimeDays ?? 0;
  const uptime = live ? `Up ${days < 1 ? "<1 day" : days === 1 ? "1 day" : days + " days"}` : "";
  const detail = tile.state === "none" ? "No reading yet"
    : tile.state === "stale" ? "Last reading " + formatTimestamp(tile.measuredAt!, timeZone)
      : tile.offender ? `${tile.offender.name} ${tile.offender.percent}%` : "";
  const fill = tile.state === "bad" ? ink : tile.state === "warn" ? light : "";
  return `<g class="health-tile health-${tile.state}">
    ${fill ? `<rect x="${x - 8}" y="${y - 2}" width="190" height="134" fill="${fill}"/>` : ""}
    <g class="health-icon" transform="translate(${x},${y + 6})" fill="none" stroke="${ink}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="3" width="20" height="14" rx="2"/><path d="M8 21h8M12 17v4"/></g>
    ${text(x + 32, y + 25, "Health", "device-label")}
    ${text(x - 2, y + 72, live ? tile.state.toUpperCase() : "—", "battery-number")}
    ${uptime ? text(x, y + 100, uptime, "health-line") : ""}
    ${detail ? text(x, y + 122, detail, live ? "health-line" : "meta") : ""}
    </g>`;
}

function deviceIcon(id: typeof BATTERY_DEVICE_IDS[number], x: number, y: number): string {
  const shapes = id === "phone"
    ? '<rect x="5" y="0" width="15" height="24" rx="3"/><path d="M10 4h5M11 20h3"/>'
    : id === "watch"
      ? '<path d="M8 5V0h8v5M8 19v5h8v-5"/><circle cx="12" cy="12" r="8"/><path d="M12 8v5l3 2"/>'
      : '<path d="M3 16v-4a9 9 0 0 1 18 0v4"/><rect x="1" y="13" width="5" height="10" rx="2"/><rect x="18" y="13" width="5" height="10" rx="2"/>';
  return `<g class="device-icon" transform="translate(${x},${y})" fill="none" stroke="${ink}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${shapes}</g>`;
}

function batteryAccent(x: number, y: number, value: number): string {
  const cells = Array.from({ length: value / 10 }, (_, i) =>
    `<rect class="battery-segment filled" x="${x + 4 + i * 16}" y="${y + 4}" width="14" height="14"/>`).join("");
  return `<rect class="battery-shell" x="${x + 1}" y="${y + 1}" width="164" height="20" rx="3" fill="none" stroke-width="2"/>
    <rect class="battery-segment filled" x="${x + 167}" y="${y + 6}" width="4" height="10"/>${cells}`;
}

function renderStocks(data: DashboardData): string {
  const stocks = data.stocks;
  const compact = stocks.length > 6;
  const rowHeight = Math.min(64, 324 / Math.max(1, stocks.length));
  const rows = stocks.map((stock, index) => {
    const y = (compact ? 124 : 130) + index * rowHeight;
    return `${text(28, y, stock.symbol, compact ? "compact" : "symbol")}
      ${compact ? "" : text(28, y + 19, truncate(stock.name, 25), "meta")}
      ${text(372, y + 1, price(stock.price), compact ? "compact" : "price", "end")}
      ${text(520, y, signed(stock.changePercent) + "%", compact ? "compact" : "change", "end")}
      ${compact ? "" : text(520, y + 19, signed(stock.change) + " USD", "meta", "end")}
      ${sparkline(stock, 570, y - (compact ? 14 : 17), 198, compact ? 16 : 33)}
      ${line(28, y + (compact ? 9 : 31), 772, y + (compact ? 9 : 31), light)}`;
  }).join("");
  return documentSvg("Watchlist", "stocks", data,
    `${text(28, 96, "US EQUITIES", "label")}
     ${text(372, 96, "PRICE / USD", "label", "end")}
     ${text(520, 96, "DAY CHANGE", "label", "end")}
     ${text(570, 96, "PRICE TREND", "label")}
     ${rows || text(28, 210, "Waiting for stock quotes", "body")}`,
    stockStatus(data));
}

function providers(data: DashboardData): Array<[string, CodexUsage | undefined]> {
  return [["Codex", data.codex], ["Gemini", data.gemini]];
}

// The AI values exactly as displayed; changes only when a rendered number, bar, or reset time does.
export function aiUsageFingerprint(data: DashboardData): string {
  return JSON.stringify(providers(data).map(([name, usage]) => [name,
    (["primary", "secondary"] as const).map(id => {
      const window = usage?.windows.find(w => w.id === id);
      return window ? [remaining(window), window.resetsAt ? formatReset(window.resetsAt, data.timeZone) : null] : null;
    }), usage?.credits ? percent(100 - usage.credits.usedPercent) : null, ...thirdPartyValues(usage)]));
}


function documentSvg(title: string, active: DisplayPageId, data: DashboardData, body: string, footer: string): string {
  const tabs = DISPLAY_PAGE_IDS.map((id, i) => {
    const x = 657 + i * 66;
    return `${id === active ? `<rect x="${x - 8}" y="448" width="60" height="23" fill="${ink}"/>` : ""}
      ${text(x + 22, 464, ["HOME", "STOCKS"][i]!, id === active ? "nav selected" : "nav", "middle")}`;
  }).join("");
  return `<?xml version="1.0" encoding="UTF-8"?>
  <svg xmlns="http://www.w3.org/2000/svg" width="${DISPLAY_WIDTH}" height="${DISPLAY_HEIGHT}" viewBox="0 0 800 480">
    <rect width="800" height="480" fill="#ffffff"/>
    <style>
      text { font-family: "DejaVu Sans", Arial, sans-serif; fill: ${ink}; }
      .brand { font-size: 12px; font-weight: 700; letter-spacing: 2px; }
      .title { font-size: 28px; font-weight: 700; }
      .label { font-size: 12px; font-weight: 700; letter-spacing: 1px; }
      .symbol { font-size: 23px; font-weight: 700; }
      .price { font-size: 27px; font-weight: 700; }
      .change { font-size: 22px; font-weight: 700; }
      .compact { font-size: 18px; font-weight: 700; }
      .meta { font-size: 13px; fill: ${gray}; }
      .body { font-size: 18px; }
      .overview-symbol { font-size: 20px; font-weight: 700; }
      .dial-number { font-size: 40px; font-weight: 700; letter-spacing: -1px; }
      .mini-label { font-size: 10px; font-weight: 700; letter-spacing: 0.5px; }
      .mini-sublabel { font-size: 8.5px; font-weight: 700; letter-spacing: 0.5px; fill: ${gray}; }
      .mini-value { font-size: 10px; font-weight: 700; }
      .mini-stale { font-size: 10px; fill: ${gray}; }
      .dial-unit { font-size: 18px; letter-spacing: 0; }
      .battery-number { font-size: 40px; font-weight: 700; letter-spacing: -1px; }
      .device-label { font-size: 18px; font-weight: 700; }
      .battery-segment.filled { fill: ${ink}; }
      .battery-shell { stroke: ${ink}; }
      .battery-muted .battery-number, .battery-muted .battery-segment.filled { fill: ${gray}; }
      .battery-muted .device-icon, .battery-muted .battery-shell { stroke: ${gray}; }
      .battery-low text, .battery-low .battery-segment.filled { fill: #ffffff; }
      .battery-low .device-icon, .battery-low .battery-shell { stroke: #ffffff; }
      .health-line { font-size: 13px; }
      .health-bad text { fill: #ffffff; }
      .health-bad .health-icon { stroke: #ffffff; }
      .health-stale text, .health-none text { fill: ${gray}; }
      .health-stale .health-icon, .health-none .health-icon { stroke: ${gray}; }
      .footer { font-size: 11px; fill: ${gray}; }
      .nav { font-size: 10px; font-weight: 700; }
      .selected { fill: #ffffff; }
    </style>
    ${text(28, 23, "INKPULSE", "brand")}
    ${text(28, 56, title, "title")}
    ${text(772, 25, formatDate(data.generatedAt, data.timeZone), "label", "end")}
    ${text(772, 51, `${data.stockSource.provider === "mock" ? "SAMPLE DATA / " : "TIMES IN "}${formatTimeZone(data.generatedAt, data.timeZone)}`, "meta", "end")}
    ${line(28, 71, 772, 71, ink, 2)}
    ${body}
    ${line(28, 440, 772, 440, ink)}
    ${text(28, 464, footer, "footer")}
    ${tabs}
  </svg>`;
}

function text(x: number, y: number, value: string, style: string, anchor = "start"): string {
  return `<text x="${x}" y="${y}" class="${style}" text-anchor="${anchor}">${escapeXml(value)}</text>`;
}

function line(x1: number, y1: number, x2: number, y2: number, color: string, width = 1): string {
  return `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${color}" stroke-width="${width}"/>`;
}

function sparkline(stock: StockQuote, x: number, y: number, width: number, height: number): string {
  const points = stock.points.filter(Number.isFinite);
  if (points.length < 2) return text(x + width / 2, y + 23, "No trend", "meta", "middle");
  const min = Math.min(...points);
  const max = Math.max(...points);
  const py = (value: number) => max === min ? y + height / 2 : y + height - (value - min) / (max - min) * height;
  const path = points.map((p, i) => `${i ? "L" : "M"}${(x + i / (points.length - 1) * width).toFixed(1)},${py(p).toFixed(1)}`).join(" ");
  return `<path d="${path}" fill="none" stroke="${ink}" stroke-width="2.5" stroke-linejoin="round" stroke-linecap="round"/>
    <circle cx="${x + width}" cy="${py(points[points.length - 1]!)}" r="3" fill="${ink}"/>`;
}

// Whole percents: tenths add visible churn without adding useful information.
function percent(value: number): number { return Math.round(Math.max(0, Math.min(100, value))); }
function remaining(window: CodexUsageWindow): number { return percent(100 - window.usedPercent); }
function signed(value: number): string { return (value > 0 ? "+" : value < 0 ? "−" : "") + Math.abs(value).toFixed(2); }
function price(value: number): string { return value.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 }); }
function truncate(value: string, max: number): string { return value.length > max ? value.slice(0, max - 1) + "…" : value; }
// Newest market time, not fetch time, so a closed market renders identical pixels.
function stockStatus(data: DashboardData): string {
  const provider = truncate(data.stockSource.provider.toUpperCase(), 16);
  const times = data.stocks.map(stock => Date.parse(stock.updatedAt)).filter(Number.isFinite);
  if (!times.length) return `${provider} / ${data.stockSource.stale ? "STALE" : "NO QUOTES"}`;
  const quotedAt = new Date(Math.max(...times)).toISOString();
  return `${provider} / ${data.stockSource.stale ? "STALE, " : ""}QUOTES AS OF ${formatTimestamp(quotedAt, data.timeZone)} ${formatTimeZone(quotedAt, data.timeZone)}`;
}
export function formatTimestamp(value: string, timeZone: string): string {
  return new Intl.DateTimeFormat("en-US", { month: "short", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false, timeZone }).format(new Date(value)).replace(",", "").toUpperCase();
}
export function formatDate(value: string, timeZone: string): string {
  return new Intl.DateTimeFormat("en-US", { weekday: "short", month: "short", day: "2-digit", timeZone }).format(new Date(value)).replace(/,/g, "").toUpperCase();
}
export function formatReset(value: string | null, timeZone: string): string {
  if (!value) return "unknown";
  return new Intl.DateTimeFormat("en-US", { weekday: "short", hour: "2-digit", minute: "2-digit", hour12: false, timeZone }).format(new Date(value));
}
function formatTimeZone(value: string, timeZone: string): string {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone, timeZoneName: "shortOffset" }).formatToParts(new Date(value));
  return (parts.find(part => part.type === "timeZoneName")?.value ?? "GMT").replace("GMT", "UTC");
}
function escapeXml(value: string): string {
  const entities: Record<string, string> = { "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;", "'": "&apos;" };
  return value.replace(/[<>&"']/g, character => entities[character] ?? character);
}
