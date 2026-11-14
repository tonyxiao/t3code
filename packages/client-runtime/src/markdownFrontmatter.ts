import { isMap, parseDocument } from "yaml";

export interface MarkdownFrontmatterEntry {
  readonly key: string;
  readonly value: string;
  readonly kind: "text" | "link" | "date" | "json" | "number" | "boolean" | "null";
}

export interface MarkdownFrontmatter {
  readonly source: string;
  /** Null when YAML cannot be represented as metadata rows. */
  readonly entries: ReadonlyArray<MarkdownFrontmatterEntry> | null;
}

// Only infer unambiguous ISO dates; identifiers and arbitrary numbers stay as written.
function parseFrontmatterDate(value: string): Date | null {
  if (!/^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2}))?$/.test(value)) {
    return null;
  }
  const calendarDate = new Date(`${value.slice(0, 10)}T00:00:00Z`);
  if (
    !Number.isFinite(calendarDate.getTime()) ||
    calendarDate.toISOString().slice(0, 10) !== value.slice(0, 10)
  ) {
    return null;
  }
  const date = new Date(value.length === 10 ? `${value}T00:00:00` : value);
  return Number.isFinite(date.getTime()) ? date : null;
}

function toFrontmatterEntry(key: string, data: unknown): MarkdownFrontmatterEntry {
  if (data === null) return { key, value: "null", kind: "null" };
  if (typeof data === "number" || typeof data === "boolean") {
    return { key, value: String(data), kind: typeof data === "number" ? "number" : "boolean" };
  }
  if (typeof data !== "string") {
    return { key, value: JSON.stringify(data, null, 2), kind: "json" };
  }
  if (parseFrontmatterDate(data)) return { key, value: data, kind: "date" };
  if (/^(?:https?:\/\/|mailto:)\S+$/i.test(data)) {
    try {
      const url = new URL(data);
      if (url.protocol === "mailto:" || url.hostname) return { key, value: data, kind: "link" };
    } catch {
      // Keep malformed URLs as text.
    }
  }
  if (/^\s*[[{]/.test(data)) {
    try {
      const json: unknown = JSON.parse(data);
      if (json !== null && typeof json === "object") {
        return { key, value: JSON.stringify(json, null, 2), kind: "json" };
      }
    } catch {
      // A string starting with a bracket may still be ordinary prose.
    }
  }
  return { key, value: data, kind: "text" };
}

/** A bounded initial value; null means the entire value fits. */
export function frontmatterValuePreview(value: string): string | null {
  const lines = value.split("\n", 7);
  if (value.length <= 400 && lines.length <= 6) return null;
  return `${lines.slice(0, 6).join("\n").slice(0, 400).trimEnd()}…`;
}

/** Format date-only values in the local calendar, without shifting them across timezones. */
export function formatFrontmatterDate(value: string, now = Date.now(), locale?: string) {
  const date = parseFrontmatterDate(value);
  if (!date) return null;
  const dateOnly = value.length === 10;
  const current = new Date(now);
  const seconds = dateOnly
    ? (Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) -
        Date.UTC(current.getFullYear(), current.getMonth(), current.getDate())) /
      1000
    : (date.getTime() - now) / 1000;
  const units = [
    ["year", 365 * 86400],
    ["month", 30 * 86400],
    ["day", 86400],
    ["hour", 3600],
    ["minute", 60],
    ["second", 1],
  ] as const;
  const [unit, divisor] =
    units.find(([, size]) => Math.abs(seconds) >= size) ?? units[dateOnly ? 2 : 5];
  return {
    absolute: new Intl.DateTimeFormat(locale, {
      dateStyle: "medium",
      ...(dateOnly ? {} : { timeStyle: "short" as const }),
    }).format(date),
    relative: new Intl.RelativeTimeFormat(locale, { numeric: "auto" }).format(
      Math.round(seconds / divisor),
      unit,
    ),
  };
}

/** Splits a file's leading YAML header, retaining the body offset for source edits. */
export function parseMarkdownFrontmatter(text: string): {
  readonly body: string;
  readonly bodyOffset: number;
  readonly frontmatter: MarkdownFrontmatter | null;
} {
  const opening = /^\uFEFF?---[ \t]*\r?\n/.exec(text);
  if (!opening) return { body: text, bodyOffset: 0, frontmatter: null };

  const closing = /^(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/m.exec(text.slice(opening[0].length));
  if (!closing) return { body: text, bodyOffset: 0, frontmatter: null };

  const source = text.slice(opening[0].length, opening[0].length + closing.index);
  const bodyOffset = opening[0].length + closing.index + closing[0].length;
  let entries: MarkdownFrontmatter["entries"] = null;
  try {
    const document = parseDocument(source, { schema: "core" });
    // A leading horizontal rule followed by prose is still ordinary Markdown.
    if (document.errors.length === 0 && document.contents !== null && !isMap(document.contents)) {
      return { body: text, bodyOffset: 0, frontmatter: null };
    }
    if (document.errors.length === 0) {
      const data: unknown = document.toJS({ maxAliasCount: 100 });
      entries =
        data === null
          ? []
          : Object.entries(data as Record<string, unknown>).map(([key, value]) =>
              toFrontmatterEntry(key, value),
            );
    }
  } catch {
    // Keep malformed YAML and unsupported/cyclic values readable in the preview.
  }
  return { body: text.slice(bodyOffset), bodyOffset, frontmatter: { source, entries } };
}
