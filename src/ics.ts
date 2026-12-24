import type { TemporalPoint } from "./types.js";
import { formatRule, recur, ruleFromString, type RecurRule } from "./recur.js";
import {
  formatDateLines,
  joinLines,
  parseContentLine,
  parseDateValue,
  splitLines,
} from "./rfc5545.js";
import type { Seq } from "./seq.js";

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
    lines.push(...formatDateLines("DTSTART", [e.start]));
    if (e.end) lines.push(...formatDateLines("DTEND", [e.end]));
    if (e.rrule) {
      const rrule = typeof e.rrule === "string" ? e.rrule.replace(/^RRULE:/i, "") : formatRule(e.rrule);
      if (/[\r\n]/.test(rrule)) throw new RangeError("temporals: an RRULE string must not contain a line break");
      lines.push(`RRULE:${rrule}`);
    }
    if (e.exdate) lines.push(...formatDateLines("EXDATE", e.exdate));
    if (e.rdate) lines.push(...formatDateLines("RDATE", e.rdate));
    lines.push("END:VEVENT");
  }
  lines.push("END:VCALENDAR");
  return joinLines(lines);
}

/** Parse an iCalendar string into events (Temporal values, RRULE as a string). */
export function fromICS(text: string): ICSEvent[] {
  const events: ICSEvent[] = [];
  let cur: ICSEvent | null = null;
  // Depth of components nested inside the current VEVENT (VALARM, …). Their
  // properties belong to them, not to the event.
  let nested = 0;

  for (const line of splitLines(text)) {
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
    const { name, params, value } = parseContentLine(line);
    switch (name) {
      case "UID":
        cur.uid = unescapeText(value);
        break;
      case "SUMMARY":
        cur.summary = unescapeText(value);
        break;
      case "DTSTART":
        cur.start = parseDateValue(params, value);
        break;
      case "DTEND":
        cur.end = parseDateValue(params, value);
        break;
      case "RRULE":
        cur.rrule = value;
        break;
      case "EXDATE":
        (cur.exdate ??= []).push(...value.split(",").map((v) => parseDateValue(params, v)));
        break;
      case "RDATE":
        (cur.rdate ??= []).push(...value.split(",").map((v) => parseDateValue(params, v)));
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
