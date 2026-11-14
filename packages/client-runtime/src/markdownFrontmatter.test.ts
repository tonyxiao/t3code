import { describe, expect, it } from "vite-plus/test";

import {
  formatFrontmatterDate,
  frontmatterValuePreview,
  parseMarkdownFrontmatter,
} from "./markdownFrontmatter.js";

describe("parseMarkdownFrontmatter", () => {
  it("detects URLs, timestamps and JSON strings while keeping ambiguous or unsafe text literal", () => {
    const entries = parseMarkdownFrontmatter(`---
website: https://example.com/path?q=1
email: mailto:hello@example.com
timestamp: 2026-08-15T13:45:00Z
json: '{"items":[1,true,null]}'
invalid_date: 2026-02-30
ambiguous_date: 08/15/26
identifier: "1234567890"
unsafe: javascript:alert(1)
invalid_url: https://
prose: "[not JSON]"
---`).frontmatter?.entries;
    expect(entries?.map(({ key, kind }) => [key, kind])).toEqual([
      ["website", "link"],
      ["email", "link"],
      ["timestamp", "date"],
      ["json", "json"],
      ["invalid_date", "text"],
      ["ambiguous_date", "text"],
      ["identifier", "text"],
      ["unsafe", "text"],
      ["invalid_url", "text"],
      ["prose", "text"],
    ]);
    expect(entries?.find(({ key }) => key === "json")?.value).toBe(
      JSON.stringify({ items: [1, true, null] }, null, 2),
    );
  });

  it("formats absolute and relative dates for past, future and today", () => {
    const now = new Date("2026-11-13T12:00:00").getTime();
    expect(formatFrontmatterDate("2026-11-13", now, "en-US")).toEqual({
      absolute: "Nov 13, 2026",
      relative: "today",
    });
    expect(formatFrontmatterDate("2026-11-12", now, "en-US")?.relative).toBe("yesterday");
    expect(formatFrontmatterDate("2026-11-14", now, "en-US")?.relative).toBe("tomorrow");
    expect(
      formatFrontmatterDate("2026-11-13T13:00:00Z", Date.parse("2026-11-13T12:00:00Z"), "en-US")
        ?.relative,
    ).toBe("in 1 hour");
    expect(formatFrontmatterDate("2026-02-30", now)).toBeNull();
  });

  it("bounds previews by characters and lines while retaining full values", () => {
    expect(frontmatterValuePreview("Short value")).toBeNull();
    const long = "x".repeat(500);
    const result = parseMarkdownFrontmatter(`---\nlong: ${long}\n---`);
    expect(result.frontmatter?.entries?.[0]?.value).toBe(long);
    expect(frontmatterValuePreview(long)).toBe(`${"x".repeat(400)}…`);
    expect(frontmatterValuePreview("1\n2\n3\n4\n5\n6\n7")).toBe("1\n2\n3\n4\n5\n6…");
  });

  it("renders YAML scalars and nested metadata without interpreting Markdown", () => {
    const result = parseMarkdownFrontmatter(
      [
        "---",
        'display_name: "Example GmbH"',
        "rank: 16",
        "verified: true",
        "interest: null",
        'email: ""',
        "signup_date: 2026-08-15",
        'description: "**literal** <b>text</b>"',
        "sources:",
        '  [{ "url": "https://example.com", "quote": "Contact", }, ]',
        "---",
        "",
        "# Communication history",
      ].join("\n"),
    );

    expect(result.frontmatter?.entries).toEqual([
      { key: "display_name", value: "Example GmbH", kind: "text" },
      { key: "rank", value: "16", kind: "number" },
      { key: "verified", value: "true", kind: "boolean" },
      { key: "interest", value: "null", kind: "null" },
      { key: "email", value: "", kind: "text" },
      { key: "signup_date", value: "2026-08-15", kind: "date" },
      { key: "description", value: "**literal** <b>text</b>", kind: "text" },
      {
        key: "sources",
        value: JSON.stringify([{ url: "https://example.com", quote: "Contact" }], null, 2),
        kind: "json",
      },
    ]);
    expect(result.body).toBe("\n# Communication history");
  });

  it.each(["---", "..."])(
    "supports %s closing fences, BOM, CRLF and source edit offsets",
    (fence) => {
      const text = `\uFEFF--- \r\ntitle: Example\r\n${fence} \r\n\r\n- [ ] Follow up\r\n`;
      const result = parseMarkdownFrontmatter(text);
      expect(result.frontmatter?.entries).toEqual([
        { key: "title", value: "Example", kind: "text" },
      ]);
      expect(result.body).toBe("\r\n- [ ] Follow up\r\n");
      const markerOffset = result.body.indexOf("[ ]") + result.bodyOffset;
      expect(text.slice(markerOffset, markerOffset + 3)).toBe("[ ]");
      expect(text.slice(0, markerOffset) + "[x]" + text.slice(markerOffset + 3)).toBe(
        text.replace("[ ]", "[x]"),
      );
    },
  );

  it("supports multiline strings and headers ending at EOF", () => {
    expect(
      parseMarkdownFrontmatter("---\ndescription: |\n  First line\n  Second line\n---").frontmatter
        ?.entries,
    ).toEqual([{ key: "description", value: "First line\nSecond line\n", kind: "text" }]);
    expect(parseMarkdownFrontmatter("---\n---").frontmatter?.entries).toEqual([]);
  });

  it.each([
    "# Plain Markdown\n---\n",
    "---\ntitle: Unclosed\n# Body",
    "---\nOrdinary prose\n---\n# Body",
    "\n---\ntitle: Not at the start\n---\n",
    "```yaml\n---\ntitle: Code\n---\n```",
    "---\n# Heading\n\nParagraph\n---\n",
  ])("preserves ordinary Markdown and incomplete headers: %s", (text) => {
    expect(parseMarkdownFrontmatter(text)).toEqual({
      body: text,
      bodyOffset: 0,
      frontmatter: null,
    });
  });

  it.each([
    "title: [unclosed\n",
    "title: First\ntitle: Duplicate\n",
    "recursive: &recursive\n  self: *recursive\n",
  ])("keeps invalid or cyclic metadata readable: %s", (source) => {
    const result = parseMarkdownFrontmatter(`---\n${source}---\n# Body`);
    expect(result.frontmatter).toEqual({ source, entries: null });
    expect(result.body).toBe("# Body");
  });

  it("supports ordinary YAML aliases", () => {
    expect(
      parseMarkdownFrontmatter("---\nname: &name Example\ndisplay_name: *name\n---\n").frontmatter
        ?.entries,
    ).toEqual([
      { key: "name", value: "Example", kind: "text" },
      { key: "display_name", value: "Example", kind: "text" },
    ]);
  });
});
