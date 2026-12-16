/*
 * Copyright OpenSearch Contributors
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * A one-line, readable cause for an OpenSearch alert's error message.
 *
 * An alert in Error state carries the monitor's whole exception as its message, e.g.
 * `Failed fetching inputs: OpenSearchStatusException[{"error":{"root_cause":[{"type":
 * "index_not_found_exception","reason":"no such index [logs]",...}]...}]`. The useful part is
 * the first root cause's type and reason. The embedded JSON is often cut off or followed by
 * more text, so the two fields are read with patterns rather than by parsing the JSON.
 */
export interface AlertErrorCause {
  /** The first root cause's `type`, e.g. `index_not_found_exception`. */
  type?: string;
  /** The first root cause's `reason`. */
  reason?: string;
  /** One line for the UI: "Index not found: no such index [logs]", else the message's first line. */
  summary: string;
}

const ROOT_CAUSE = /"root_cause"\s*:\s*\[\s*\{/;
const JSON_STRING = '"((?:[^"\\\\]|\\\\.)*)"';
const TYPE_FIELD = new RegExp(`"type"\\s*:\\s*${JSON_STRING}`);
const REASON_FIELD = new RegExp(`"reason"\\s*:\\s*${JSON_STRING}`);

function unescapeJsonString(value: string): string {
  try {
    return JSON.parse(`"${value}"`);
  } catch (_e) {
    return value;
  }
}

/** The index of the first `}` outside a JSON string, or -1 (a cut-off object). */
function closingBraceIndex(text: string): number {
  let inString = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inString && c === '\\') i++;
    else if (c === '"') inString = !inString;
    else if (!inString && c === '}') return i;
  }
  return -1;
}
/** `index_not_found_exception` → "Index not found". */
export function humanizeErrorType(type: string): string {
  const words = type
    .replace(/_?exception$/i, '')
    .replace(/[_-]+/g, ' ')
    .trim();
  if (!words) return type;
  return words.charAt(0).toUpperCase() + words.slice(1).toLowerCase();
}

export function parseAlertErrorCause(message: string | undefined | null): AlertErrorCause {
  const text = (message ?? '').trim();
  const firstLine = text.split(/\r?\n/, 1)[0].trim();
  const start = text.search(ROOT_CAUSE);
  if (start >= 0) {
    // Only the first root cause object: up to its closing brace (a `}` inside a quoted value
    // doesn't count), or the rest when it is cut off.
    const fromCause = text.slice(start).replace(ROOT_CAUSE, '');
    const end = closingBraceIndex(fromCause);
    const cause = end >= 0 ? fromCause.slice(0, end) : fromCause;
    const typeMatch = cause.match(TYPE_FIELD);
    const reasonMatch = cause.match(REASON_FIELD);
    const type = typeMatch ? unescapeJsonString(typeMatch[1]) : undefined;
    const reason = reasonMatch ? unescapeJsonString(reasonMatch[1]) : undefined;
    if (type && reason) return { type, reason, summary: `${humanizeErrorType(type)}: ${reason}` };
    if (reason) return { reason, summary: reason };
    if (type) return { type, summary: humanizeErrorType(type) };
  }
  return { summary: firstLine };
}
