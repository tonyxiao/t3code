import type { ScopedThreadRef } from "@t3tools/contracts";
import {
  formatFrontmatterDate,
  frontmatterValuePreview,
  type MarkdownFrontmatterEntry,
  parseMarkdownFrontmatter,
} from "@t3tools/client-runtime/markdown-frontmatter";
import { ChevronRightIcon } from "lucide-react";
import { useCallback, useMemo, useState } from "react";

import { SyntaxHighlightedJson } from "~/components/SyntaxHighlightedJson";
import ChatMarkdown from "~/components/ChatMarkdown";
import { resolvePathLinkTarget } from "~/terminal-links";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "~/components/ui/collapsible";
import { Button } from "~/components/ui/button";

function FrontmatterValue({ entry }: { readonly entry: MarkdownFrontmatterEntry }) {
  const [expanded, setExpanded] = useState(false);
  const preview = frontmatterValuePreview(entry.value);
  const value = !expanded && preview !== null ? preview : entry.value;
  const date = entry.kind === "date" ? formatFrontmatterDate(entry.value) : null;
  return (
    <div>
      <div
        className={
          entry.kind === "json" ? "whitespace-pre-wrap font-mono text-xs" : "whitespace-pre-wrap"
        }
      >
        {entry.kind === "link" ? (
          <a
            href={entry.value}
            target="_blank"
            rel="noopener noreferrer"
            className="text-primary underline underline-offset-2"
          >
            {value}
          </a>
        ) : date ? (
          <>
            <time dateTime={entry.value} className="font-mono text-xs">
              {date.absolute}
            </time>
            <span className="ml-2 text-muted-foreground">({date.relative})</span>
          </>
        ) : entry.kind === "json" ? (
          <SyntaxHighlightedJson content={value} />
        ) : (
          value
        )}
      </div>
      {preview !== null ? (
        <div className="mt-1">
          <Button
            variant="link"
            size="compact"
            aria-expanded={expanded}
            aria-label={`${expanded ? "Show less" : "Show more"} ${entry.key}`}
            onClick={() => setExpanded((value) => !value)}
          >
            {expanded ? "Show less" : "Show more"}
          </Button>
        </div>
      ) : null}
    </div>
  );
}

export function FileMarkdownPreview(props: {
  readonly cwd: string;
  readonly relativePath: string;
  readonly text: string;
  readonly threadRef: ScopedThreadRef;
  readonly onTaskListChange?:
    | ((input: { readonly markerOffset: number; readonly checked: boolean }) => void)
    | undefined;
}) {
  const handleTaskListChange = props.onTaskListChange;
  const { body, bodyOffset, frontmatter } = useMemo(
    () => parseMarkdownFrontmatter(props.text),
    [props.text],
  );
  const onTaskListChange = useCallback(
    (input: { readonly markerOffset: number; readonly checked: boolean }) => {
      handleTaskListChange?.({ ...input, markerOffset: input.markerOffset + bodyOffset });
    },
    [handleTaskListChange, bodyOffset],
  );
  const lastSeparator = Math.max(
    props.relativePath.lastIndexOf("/"),
    props.relativePath.lastIndexOf("\\"),
  );
  const imageBaseDir =
    lastSeparator >= 0
      ? resolvePathLinkTarget(props.relativePath.slice(0, lastSeparator), props.cwd)
      : props.cwd;

  return (
    <div className="w-full min-w-0 px-6 py-5">
      {frontmatter && (frontmatter.entries === null || frontmatter.entries.length > 0) ? (
        <div className="mb-6 overflow-hidden rounded-md border border-border text-sm">
          <Collapsible key={props.relativePath} defaultOpen>
            <CollapsibleTrigger className="flex w-full items-center gap-2 bg-muted/30 px-3 py-2 text-left font-medium text-foreground data-panel-open:[&_svg]:rotate-90">
              <ChevronRightIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
              <span>Frontmatter</span>
              {frontmatter.entries ? (
                <span className="ml-auto text-xs font-normal text-muted-foreground">
                  {frontmatter.entries.length} fields
                </span>
              ) : null}
            </CollapsibleTrigger>
            <CollapsiblePanel>
              <div
                role="region"
                aria-label="Frontmatter metadata"
                tabIndex={0}
                className="max-h-80 overflow-y-auto overscroll-contain border-t border-border"
              >
                {frontmatter.entries === null ? (
                  <pre
                    aria-label="Frontmatter"
                    className="whitespace-pre-wrap break-words bg-muted/30 p-3 font-mono text-xs"
                  >
                    {frontmatter.source}
                  </pre>
                ) : (
                  <table aria-label="Frontmatter" className="w-full table-fixed border-collapse">
                    <tbody>
                      {frontmatter.entries.map((entry) => (
                        <tr key={entry.key} className="border-b border-border last:border-0">
                          <th
                            scope="row"
                            className="w-1/3 bg-muted/30 px-3 py-2 text-left align-top font-medium [overflow-wrap:anywhere]"
                          >
                            {entry.key}
                          </th>
                          <td className="whitespace-pre-wrap px-3 py-2 align-top [overflow-wrap:anywhere]">
                            <FrontmatterValue
                              key={`${props.relativePath}:${entry.key}`}
                              entry={entry}
                            />
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>
            </CollapsiblePanel>
          </Collapsible>
        </div>
      ) : null}
      <ChatMarkdown
        text={body}
        cwd={props.cwd}
        imageBaseDir={imageBaseDir}
        threadRef={props.threadRef}
        onTaskListChange={props.onTaskListChange ? onTaskListChange : undefined}
      />
    </div>
  );
}
