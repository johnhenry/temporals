import type { Temporal } from "temporal-polyfill";
import type { TemporalPoint } from "./types.js";
import { kindOf } from "./internal.js";
import { formatRule, recur, ruleFromString, type RecurRule } from "./recur.js";
import type { Seq } from "./seq.js";
import { getTemporal } from "./temporal.js";

/**
 * Minimal iCalendar (RFC 5545) import/export for recurring events — DTSTART,
 * DTEND, RRULE, EXDATE, RDATE, plus UID/SUMMARY. Public entry for the
 * `@johnhenry/temporals/ics` subpath. Round-trips with {@link recur} (RRULE + EXDATE/RDATE).
 */

export interface ICSEvent<T extends TemporalPoint = TemporalPoint> {
  /** Unique identifier (UID). */
  uid?: string;
  /** Event title (SUMMARY). */
  summary?: string;
  /** Event start (DTSTART). */
  start: T;
  /** Event end (DTEND). */
  end?: T;
  /** RRULE string or a structured rule. */
  rrule?: string | RecurRule<T>;
  /** EXDATE — occurrences to remove. */
  exdate?: T[];
  /** RDATE — extra occurrences to add. */
  rdate?: T[];
}

const pad = (n: number, len = 2) => String(Math.abs(n)).padStart(len, "0");

function packDateTime(dt: { year: number; month: number; day: number; hour: number; minute: number; second: number }): string {
  return `${pad(dt.year, 4)}${pad(dt.month)}${pad(dt.day)}T${pad(dt.hour)}${pad(dt.minute)}${pad(dt.second)}`;
}

/** ICS property params + value text for a Temporal point. */
function icsValue(v: TemporalPoint): { params: string; text: string } {
  const k = kindOf(v);
  if (k === "date") {
    const d = v as Temporal.PlainDate;
    return { params: ";VALUE=DATE", text: `${pad(d.year, 4)}${pad(d.month)}${pad(d.day)}` };
  }
  if (k === "zoneddatetime") {
    const z = v as Temporal.ZonedDateTime;
    return { params: `;TZID=${z.timeZoneId}`, text: packDateTime(z.toPlainDateTime()) };
  }
  if (k === "instant") {
    const inst = v as Temporal.Instant;
    return { params: "", text: `${packDateTime(inst.toZonedDateTimeISO("UTC").toPlainDateTime())}Z` };
  }
  return { params: "", text: packDateTime(v as Temporal.PlainDateTime) };
}

function groupDates(name: string, dates: TemporalPoint[]): string {
  if (dates.length === 0) return "";
  const params = icsValue(dates[0]!).params;
  const text = dates.map((d) => icsValue(d).text).join(",");
  return `${name}${params}:${text}`;
}

/** Escape a TEXT value (RFC 5545 section 3.3.11): backslash, `;`, `,` and line breaks. */
function escapeText(text: string): string {
  return text
    .replace(/\\/g, "\\\\")
    .replace(/;/g, "\\;")
    .replace(/,/g, "\\,")
    .replace(/\r\n|\r|\n/g, "\\n");
}

/** Reverse {@link escapeText}. An unknown escape keeps the character after the backslash. */
function unescapeText(text: string): string {
  return text.replace(/\\([\s\S])/g, (_, c: string) => (c === "n" || c === "N" ? "\n" : c));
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

function randomUid(): string {
  const c = (globalThis as unknown as { crypto?: { randomUUID?: () => string } }).crypto;
  const id =
    typeof c?.randomUUID === "function"
      ? c.randomUUID()
      : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}${Math.random().toString(36).slice(2)}`;
  return `${id}@temporals`;
}

/**
 * Serialise events to an iCalendar (`.ics`) string (CRLF line endings).
 *
 * Every VEVENT gets the `UID` and `DTSTAMP` that RFC 5545 requires: an event
 * without a `uid` is given a random one (pass `uid` for stable output), and
 * `DTSTAMP` is the time of the call. `UID` and `SUMMARY` are escaped as TEXT,
 * and lines longer than 75 octets are folded.
 */
export function toICS(events: ICSEvent[]): string {
  const lines = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//temporals//EN", "CALSCALE:GREGORIAN"];
  const dtstamp = `${new Date().toISOString().slice(0, 19).replace(/[-:]/g, "")}Z`;
  for (const e of events) {
    lines.push("BEGIN:VEVENT");
    lines.push(`UID:${escapeText(e.uid || randomUid())}`);
    lines.push(`DTSTAMP:${dtstamp}`);
    if (e.summary) lines.push(`SUMMARY:${escapeText(e.summary)}`);
    const s = icsValue(e.start);
    lines.push(`DTSTART${s.params}:${s.text}`);
    if (e.end) {
      const en = icsValue(e.end);
      lines.push(`DTEND${en.params}:${en.text}`);
    }
    if (e.rrule) {
      const rrule = typeof e.rrule === "string" ? e.rrule.replace(/^RRULE:/i, "") : formatRule(e.rrule);
      if (/[\r\n]/.test(rrule)) throw new RangeError("temporals: an RRULE string must not contain a line break");
      lines.push(`RRULE:${rrule}`);
    }
    if (e.exdate?.length) lines.push(groupDates("EXDATE", e.exdate));
    if (e.rdate?.length) lines.push(groupDates("RDATE", e.rdate));
    lines.push("END:VEVENT");
  }
  lines.push("END:VCALENDAR");
  return lines.map(fold).join("\r\n");
}

function parseICSDate(params: Record<string, string>, text: string): TemporalPoint {
  const T = getTemporal();
  const iso = (s: string) =>
    `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}` +
    (s.length > 8 ? `T${s.slice(9, 11)}:${s.slice(11, 13)}:${s.slice(13, 15)}` : "");
  if (params["VALUE"] === "DATE") return T.PlainDate.from(iso(text));
  if (params["TZID"]) return T.ZonedDateTime.from(`${iso(text)}[${params["TZID"]}]`);
  if (text.endsWith("Z")) return T.Instant.from(`${iso(text.slice(0, -1))}Z`);
  return T.PlainDateTime.from(iso(text));
}

function splitProp(line: string): { name: string; params: Record<string, string>; value: string } {
  const colon = line.indexOf(":");
  const head = line.slice(0, colon);
  const value = line.slice(colon + 1);
  const [name, ...paramParts] = head.split(";");
  const params: Record<string, string> = {};
  for (const p of paramParts) {
    const eq = p.indexOf("=");
    params[p.slice(0, eq).toUpperCase()] = p.slice(eq + 1);
  }
  return { name: name!.toUpperCase(), params, value };
}

/** Parse an iCalendar string into events (Temporal values, RRULE as a string). */
export function fromICS(text: string): ICSEvent[] {
  // Unfold RFC 5545 line continuations (CRLF + space/tab).
  const unfolded = text.replace(/\r?\n[ \t]/g, "");
  const lines = unfolded.split(/\r?\n/);
  const events: ICSEvent[] = [];
  let cur: ICSEvent | null = null;
  // Depth of components nested inside the current VEVENT (VALARM, …). Their
  // properties belong to them, not to the event.
  let nested = 0;

  for (const raw of lines) {
    const line = raw.trim();
    if (cur && /^BEGIN:/i.test(line)) {
      nested++;
      continue;
    }
    if (nested > 0) {
      if (/^END:/i.test(line)) nested--;
      continue;
    }
    if (line === "BEGIN:VEVENT") {
      cur = { start: undefined as unknown as TemporalPoint };
      continue;
    }
    if (line === "END:VEVENT") {
      if (cur) events.push(cur);
      cur = null;
      continue;
    }
    if (!cur || !line.includes(":")) continue;
    const { name, params, value } = splitProp(line);
    switch (name) {
      case "UID":
        cur.uid = unescapeText(value);
        break;
      case "SUMMARY":
        cur.summary = unescapeText(value);
        break;
      case "DTSTART":
        cur.start = parseICSDate(params, value);
        break;
      case "DTEND":
        cur.end = parseICSDate(params, value);
        break;
      case "RRULE":
        cur.rrule = value;
        break;
      case "EXDATE":
        (cur.exdate ??= []).push(...value.split(",").map((v) => parseICSDate(params, v)));
        break;
      case "RDATE":
        (cur.rdate ??= []).push(...value.split(",").map((v) => parseICSDate(params, v)));
        break;
    }
  }
  return events;
}

/** Turn a parsed (or constructed) ICS event into a lazy occurrence sequence. */
export function icsToSeq<T extends TemporalPoint>(event: ICSEvent<T>): Seq<T> {
  if (!event.rrule) throw new RangeError("temporals: icsToSeq requires an event with an RRULE");
  const rule =
    typeof event.rrule === "string" ? ruleFromString(event.rrule, event.start) : event.rrule;
  return recur({ ...rule, include: event.rdate, exclude: event.exdate });
}
