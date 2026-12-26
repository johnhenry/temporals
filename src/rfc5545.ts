import type { Temporal } from "temporal-polyfill";
import type { TemporalPoint } from "./types.js";
import { kindOf } from "./internal.js";
import { getTemporal } from "./temporal.js";

/**
 * RFC 5545 content lines and date values: the one place that reads and writes
 * them, shared by `formatRule`, `parseRecurrenceSet` / `formatRecurrenceSet`
 * and the `@johnhenry/temporals/ics` subpath. Internal, not exported.
 */

const pad = (n: number, len = 2) => String(Math.abs(n)).padStart(len, "0");

/** Four digits, or Temporal's signed six-digit form for a year RFC 5545 cannot write. */
const packYear = (y: number) =>
  y >= 0 && y <= 9999 ? pad(y, 4) : `${y < 0 ? "-" : "+"}${pad(y, 6)}`;

function packDate(d: { year: number; month: number; day: number }): string {
  return `${packYear(d.year)}${pad(d.month)}${pad(d.day)}`;
}

function packDateTime(dt: Temporal.PlainDateTime): string {
  return `${packDate(dt)}T${pad(dt.hour)}${pad(dt.minute)}${pad(dt.second)}`;
}

function packInstant(inst: Temporal.Instant): string {
  return `${packDateTime(inst.toZonedDateTimeISO("UTC").toPlainDateTime())}Z`;
}

/**
 * An UNTIL value in the RFC 5545 basic form: `20260106`, `20260106T090000`, or
 * a UTC date-time `20260103T110000Z` for a `ZonedDateTime` or an `Instant`.
 * Always in the ISO calendar, whole seconds. A `PlainTime` or `PlainYearMonth`
 * has no RFC 5545 form and keeps its Temporal string.
 */
export function formatUntil(until: TemporalPoint): string {
  switch (kindOf(until)) {
    case "zoneddatetime":
      return packInstant((until as Temporal.ZonedDateTime).toInstant());
    case "instant":
      return packInstant(until as Temporal.Instant);
    case "datetime":
      return packDateTime((until as Temporal.PlainDateTime).withCalendar("iso8601"));
    case "date":
      return packDate((until as Temporal.PlainDate).withCalendar("iso8601"));
    default:
      return until.toString();
  }
}

/** Quote a parameter value that contains `:`, `;` or `,` (RFC 5545 section 3.2). */
const paramValue = (v: string) => (/[:;,]/.test(v) ? `"${v}"` : v);

/** Property params + value text for a Temporal point, in the ISO calendar, the only one a file can have. */
export function formatDateValue(v: TemporalPoint): { params: string; text: string } {
  const k = kindOf(v);
  if (k === "date") return { params: ";VALUE=DATE", text: packDate((v as Temporal.PlainDate).withCalendar("iso8601")) };
  if (k === "zoneddatetime") {
    const z = v as Temporal.ZonedDateTime;
    return { params: `;TZID=${paramValue(z.timeZoneId)}`, text: packDateTime(z.toPlainDateTime().withCalendar("iso8601")) };
  }
  if (k === "instant") return { params: "", text: packInstant(v as Temporal.Instant) };
  return { params: "", text: packDateTime((v as Temporal.PlainDateTime).withCalendar("iso8601")) };
}

/** Whether `v` is the later of the two moments that a repeated local time stands for. */
function isSecondCopy(v: TemporalPoint): boolean {
  if (kindOf(v) !== "zoneddatetime") return false;
  const z = v as Temporal.ZonedDateTime;
  return z.toPlainDateTime().toZonedDateTime(z.timeZoneId).offsetNanoseconds !== z.offsetNanoseconds;
}

/**
 * EXDATE / RDATE lines for a list of dates: one line for each distinct set of
 * parameters, since a line's `VALUE` / `TZID` applies to all of its values.
 *
 * A local time that occurs twice (the clock goes back) means the first of the two
 * in a file, so an EXDATE or RDATE at the second is written in UTC. DTSTART and
 * DTEND keep their zone.
 */
export function formatDateLines(name: string, dates: readonly TemporalPoint[]): string[] {
  const groups = new Map<string, string[]>();
  for (const d of dates) {
    const inUtc = (name === "EXDATE" || name === "RDATE") && isSecondCopy(d);
    const { params, text } = formatDateValue(inUtc ? (d as Temporal.ZonedDateTime).toInstant() : d);
    const group = groups.get(params);
    if (group) group.push(text);
    else groups.set(params, [text]);
  }
  return [...groups].map(([params, texts]) => `${name}${params}:${texts.join(",")}`);
}

/** Parse one date value under its line's parameters. */
export function parseDateValue(params: Record<string, string>, text: string): TemporalPoint {
  const T = getTemporal();
  const iso = (s: string) =>
    `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}` +
    (s.length > 8 ? `T${s.slice(9, 11)}:${s.slice(11, 13)}:${s.slice(13, 15)}` : "");
  if (params["VALUE"] === "DATE") return T.PlainDate.from(iso(text));
  if (params["TZID"]) return T.ZonedDateTime.from(`${iso(text)}[${params["TZID"]}]`);
  if (text.endsWith("Z")) return T.Instant.from(`${iso(text.slice(0, -1))}Z`);
  return T.PlainDateTime.from(iso(text));
}

/** Split on `sep`, ignoring separators inside double quotes. */
function splitUnquoted(text: string, sep: string): string[] {
  const out: string[] = [];
  let quoted = false;
  let from = 0;
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '"') quoted = !quoted;
    else if (text[i] === sep && !quoted) {
      out.push(text.slice(from, i));
      from = i + 1;
    }
  }
  out.push(text.slice(from));
  return out;
}

export interface ContentLine {
  name: string;
  params: Record<string, string>;
  value: string;
}

/** Split a content line into name, parameters (quotes removed) and value. */
export function parseContentLine(line: string): ContentLine {
  // The value starts at the first colon outside quotes; an unbalanced quote
  // falls back to the first colon.
  const head = splitUnquoted(line, ":")[0]!;
  const colon = head.length < line.length ? head.length : line.indexOf(":");
  const [name, ...paramParts] = splitUnquoted(line.slice(0, colon), ";");
  const params: Record<string, string> = {};
  for (const p of paramParts) {
    const eq = p.indexOf("=");
    params[p.slice(0, eq).toUpperCase()] = p.slice(eq + 1).replace(/^"(.*)"$/, "$1");
  }
  return { name: name!.toUpperCase(), params, value: line.slice(colon + 1) };
}

const utf8Length = (ch: string) => {
  const cp = ch.codePointAt(0)!;
  return cp < 0x80 ? 1 : cp < 0x800 ? 2 : cp < 0x10000 ? 3 : 4;
};

/** Fold a content line to at most 75 octets per line (RFC 5545 section 3.1). */
function fold(line: string): string {
  let out = "";
  let octets = 0;
  for (const ch of line) {
    const n = utf8Length(ch);
    if (octets + n > 75) {
      out += "\r\n ";
      octets = 1; // the leading space counts toward the next line
    }
    out += ch;
    octets += n;
  }
  return out;
}

/** Fold and join content lines (CRLF). */
export function joinLines(lines: readonly string[]): string {
  return lines.map(fold).join("\r\n");
}

/** Undo folding (line break + space/tab) and split into trimmed content lines. */
export function splitLines(text: string): string[] {
  return text
    .replace(/\r?\n[ \t]/g, "")
    .split(/\r?\n/)
    .map((l) => l.trim());
}
