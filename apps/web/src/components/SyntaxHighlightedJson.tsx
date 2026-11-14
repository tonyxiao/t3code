import { Suspense, use, useMemo, type CSSProperties } from "react";

import { useTheme } from "~/hooks/useTheme";
import { resolveDiffThemeName } from "~/lib/diffRendering";
import { getSyntaxHighlighterPromise } from "~/lib/syntaxHighlighting";
import { RenderErrorBoundary } from "./RenderErrorBoundary";

interface SyntaxToken {
  readonly content: string;
  readonly offset: number;
  readonly color?: string;
  readonly fontStyle?: number;
}

function syntaxTokenStyle(token: SyntaxToken): CSSProperties {
  const fontStyle = token.fontStyle ?? 0;
  return {
    ...(token.color ? { color: token.color } : {}),
    ...(fontStyle & 1 ? { fontStyle: "italic" } : {}),
    ...(fontStyle & 2 ? { fontWeight: 700 } : {}),
    ...(fontStyle & 4 ? { textDecoration: "underline" } : {}),
  };
}

function HighlightedJsonTokens({ content, theme }: { content: string; theme: "light" | "dark" }) {
  const highlighter = use(getSyntaxHighlighterPromise("json"));
  const lines = useMemo(
    () =>
      highlighter.codeToTokens(content, {
        lang: "json",
        theme: resolveDiffThemeName(theme),
      }).tokens,
    [content, highlighter, theme],
  );

  let lineOffset = 0;
  const highlightedLines = [];
  for (const line of lines) {
    const lineContent = line.map((token) => token.content).join("");
    const lineKey = `${lineOffset}:${lineContent}`;
    const hasNextLine = lineOffset + lineContent.length < content.length;
    lineOffset += lineContent.length + 1;
    highlightedLines.push(
      <span key={lineKey}>
        {line.map((token) => (
          <span key={`${token.offset}:${token.content}`} style={syntaxTokenStyle(token)}>
            {token.content}
          </span>
        ))}
        {hasNextLine ? "\n" : null}
      </span>,
    );
  }
  return highlightedLines;
}

/** Inline JSON highlighting that preserves selectable text and falls back while loading. */
export function SyntaxHighlightedJson({ content }: { readonly content: string }) {
  const { resolvedTheme } = useTheme();
  return (
    <RenderErrorBoundary fallback={content}>
      <Suspense fallback={content}>
        <HighlightedJsonTokens content={content} theme={resolvedTheme} />
      </Suspense>
    </RenderErrorBoundary>
  );
}
