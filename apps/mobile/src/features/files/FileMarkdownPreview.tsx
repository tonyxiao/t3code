import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { useAtomValue } from "@effect/atom-react";
import { AsyncResult } from "effect/unstable/reactivity";
import { resolveMediaSource } from "@t3tools/client-runtime/media-source";
import {
  formatFrontmatterDate,
  frontmatterValuePreview,
  type MarkdownFrontmatterEntry,
  type MarkdownFrontmatter,
  parseMarkdownFrontmatter,
} from "@t3tools/client-runtime/markdown-frontmatter";
import { getBrowseDirectoryPath } from "@t3tools/client-runtime/state/projects";
import { useCallback, useMemo, useState } from "react";
import {
  Markdown,
  type CustomRenderers,
  type NodeStyleOverrides,
  type PartialMarkdownTheme,
} from "react-native-nitro-markdown";
import {
  Platform,
  Pressable,
  RefreshControl,
  ScrollView,
  Text as NativeText,
  View,
} from "react-native";

import { SymbolView } from "../../components/AppSymbol";

import { tryOpenExternalUrl } from "../../lib/openExternalUrl";
import { useFontFamily } from "../../lib/useFontFamily";
import {
  resolveMarkdownFontSizes,
  resolveNativeMarkdownTypography,
} from "../../lib/appearancePreferences";
import { useUniwindTheme } from "../../lib/useUniwindTheme";
import {
  ThreadMarkdownImage,
  ThreadMarkdownImageUnavailable,
} from "../threads/ThreadMarkdownImage";
import { useAppearancePreferences } from "../settings/appearance/AppearancePreferencesProvider";
import {
  hasNativeSelectableMarkdownText,
  SelectableMarkdownText,
  type MarkdownImageRenderer,
  type NativeMarkdownTextStyle,
} from "../../native/SelectableMarkdownText";
import { resolveWorkspaceFilePath } from "./filePath";
import { sourceHighlightAtom } from "./sourceHighlightingState";

interface MarkdownPreviewStyles {
  readonly theme: PartialMarkdownTheme;
  readonly styles: NodeStyleOverrides;
  readonly renderers: CustomRenderers;
  readonly nativeTextStyle: NativeMarkdownTextStyle;
}

const frontmatterCodeFont = Platform.OS === "ios" ? "Menlo" : "monospace";

function FrontmatterJson({ content }: { readonly content: string }) {
  const { themeAppearance } = useAppearancePreferences();
  const highlightAtom = useMemo(
    () =>
      sourceHighlightAtom({ path: "frontmatter.json", contents: content, theme: themeAppearance }),
    [content, themeAppearance],
  );
  const result = useAtomValue(highlightAtom);
  if (!AsyncResult.isSuccess(result)) return content;
  const highlightedLines = [];
  let offset = 0;
  for (const line of result.value) {
    const lineStart = offset;
    const tokens = [];
    for (const token of line) {
      tokens.push(
        <NativeText key={offset} style={{ color: token.color ?? undefined }}>
          {token.content}
        </NativeText>,
      );
      offset += token.content.length;
    }
    highlightedLines.push(
      <NativeText key={lineStart}>
        {tokens}
        {offset < content.length ? "\n" : null}
      </NativeText>,
    );
    offset += 1;
  }
  return highlightedLines;
}

function FrontmatterValue({
  entry,
  styles,
}: {
  readonly entry: MarkdownFrontmatterEntry;
  readonly styles: MarkdownPreviewStyles;
}) {
  const [expanded, setExpanded] = useState(false);
  const preview = frontmatterValuePreview(entry.value);
  const value = !expanded && preview !== null ? preview : entry.value;
  const date = entry.kind === "date" ? formatFrontmatterDate(entry.value) : null;
  return (
    <View>
      {entry.kind === "link" ? (
        <NativeText
          accessibilityRole="link"
          style={[styles.styles.text, { textDecorationLine: "underline" }]}
          onPress={() => {
            void tryOpenExternalUrl(entry.value, "markdown-link");
          }}
        >
          {value}
        </NativeText>
      ) : (
        <NativeText
          selectable
          style={[
            styles.styles.text,
            entry.kind === "json" ? { fontFamily: frontmatterCodeFont } : undefined,
          ]}
        >
          {date ? (
            <NativeText style={{ fontFamily: frontmatterCodeFont }}>{date.absolute}</NativeText>
          ) : entry.kind === "json" ? (
            <FrontmatterJson content={value} />
          ) : (
            value
          )}
          {date ? (
            <NativeText className="text-muted-foreground"> ({date.relative})</NativeText>
          ) : null}
        </NativeText>
      )}
      {preview !== null ? (
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded }}
          accessibilityLabel={`${expanded ? "Show less" : "Show more"} ${entry.key}`}
          onPress={() => setExpanded((value) => !value)}
          className="self-start py-2"
        >
          <NativeText className="text-sm text-primary underline">
            {expanded ? "Show less" : "Show more"}
          </NativeText>
        </Pressable>
      ) : null}
    </View>
  );
}

function FileFrontmatterPreview({
  frontmatter,
  styles,
}: {
  readonly frontmatter: MarkdownFrontmatter;
  readonly styles: MarkdownPreviewStyles;
}) {
  const [expanded, setExpanded] = useState(true);
  return (
    <View className="mb-6 overflow-hidden rounded-md border border-border">
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Frontmatter"
        accessibilityState={{ expanded }}
        onPress={() => setExpanded((value) => !value)}
        className="flex-row items-center gap-2 bg-muted/30 p-3"
      >
        <SymbolView
          name={expanded ? "chevron.down" : "chevron.right"}
          size={16}
          tintColorClassName="accent-muted-foreground"
        />
        <NativeText
          style={[styles.styles.text, { fontFamily: styles.nativeTextStyle.boldFontFamily }]}
        >
          Frontmatter
        </NativeText>
        {frontmatter.entries ? (
          <NativeText className="ml-auto text-xs text-muted-foreground">
            {frontmatter.entries.length} fields
          </NativeText>
        ) : null}
      </Pressable>
      {expanded ? (
        <ScrollView
          nestedScrollEnabled
          style={{ maxHeight: 320 }}
          className="border-t border-border"
        >
          {frontmatter.entries === null ? (
            <NativeText
              selectable
              className="p-3"
              style={[styles.styles.text, { fontFamily: frontmatterCodeFont }]}
            >
              {frontmatter.source}
            </NativeText>
          ) : (
            frontmatter.entries.map((entry) => (
              <View key={entry.key} className="flex-row border-b border-border last:border-b-0">
                <View className="w-1/3 bg-muted/30 p-2">
                  <NativeText
                    selectable
                    style={[
                      styles.styles.text,
                      { fontFamily: styles.nativeTextStyle.boldFontFamily },
                    ]}
                  >
                    {entry.key}
                  </NativeText>
                </View>
                <View className="min-w-0 flex-1 p-2">
                  <FrontmatterValue entry={entry} styles={styles} />
                </View>
              </View>
            ))
          )}
        </ScrollView>
      ) : null}
    </View>
  );
}

function useMarkdownPreviewStyles(renderImage?: MarkdownImageRenderer): MarkdownPreviewStyles {
  const { appearance } = useAppearancePreferences();
  const markdownFontSizes = useMemo(
    () => resolveMarkdownFontSizes(appearance.baseFontSize),
    [appearance.baseFontSize],
  );
  const nativeMarkdownTypography = useMemo(
    () => resolveNativeMarkdownTypography(appearance.baseFontSize),
    [appearance.baseFontSize],
  );
  const theme = useUniwindTheme();
  const body = theme["--color-md-body"];
  const strong = theme["--color-md-strong"];
  const link = theme["--color-md-link"];
  const blockquoteBorder = theme["--color-md-blockquote-border"];
  const blockquoteBackground = theme["--color-md-blockquote-bg"];
  const codeBackground = theme["--color-md-code-bg"];
  const codeText = theme["--color-md-code-text"];
  const horizontalRule = theme["--color-md-hr"];
  const regularFontFamily = useFontFamily("regular");
  const mediumFontFamily = useFontFamily("medium");
  const boldFontFamily = useFontFamily("bold");

  return useMemo(() => {
    const renderers: CustomRenderers = {
      link: ({ href, children }) => (
        <NativeText
          className="font-t3-medium"
          onPress={() => {
            if (href) {
              void tryOpenExternalUrl(href, "markdown-link");
            }
          }}
          style={{
            color: link,
            textDecorationLine: "none",
          }}
        >
          {children}
        </NativeText>
      ),
      image: ({ node }) =>
        node.href && renderImage
          ? (renderImage({
              href: node.href,
              alt: node.alt ?? null,
              title: node.title ?? null,
            }) ?? undefined)
          : undefined,
    };

    return {
      theme: {
        colors: {
          text: body,
          heading: strong,
          link,
          blockquote: blockquoteBorder,
          border: horizontalRule,
          surface: "transparent",
          surfaceLight: blockquoteBackground,
          accent: link,
          tableBorder: horizontalRule,
          tableHeader: blockquoteBackground,
          tableHeaderText: strong,
          tableRowOdd: blockquoteBackground,
          tableRowEven: "transparent",
          code: codeText,
          codeBackground,
        },
      },
      styles: {
        text: {
          color: body,
          fontFamily: regularFontFamily,
          fontSize: markdownFontSizes.m,
          lineHeight: markdownFontSizes.bodyLineHeight,
        },
        heading: {
          color: strong,
          fontFamily: boldFontFamily,
        },
        strong: {
          color: strong,
          fontFamily: boldFontFamily,
        },
        link: {
          color: link,
          fontFamily: mediumFontFamily,
        },
        blockquote: {
          backgroundColor: blockquoteBackground,
          borderLeftColor: blockquoteBorder,
          borderLeftWidth: 3,
          paddingLeft: 12,
        },
        code: {
          backgroundColor: codeBackground,
          color: codeText,
          fontFamily: "ui-monospace",
        },
        codeBlock: {
          backgroundColor: codeBackground,
          borderRadius: 12,
          color: codeText,
          fontFamily: "ui-monospace",
          padding: 12,
        },
        hr: {
          backgroundColor: horizontalRule,
        },
      },
      renderers,
      nativeTextStyle: {
        color: body,
        strongColor: strong,
        mutedColor: body,
        linkColor: link,
        inlineCodeColor: codeText,
        codeColor: codeText,
        codeBackgroundColor: codeBackground,
        codeBlockBackgroundColor: codeBackground,
        fileTextColor: codeText,
        skillTextColor: codeText,
        quoteMarkerColor: blockquoteBorder,
        dividerColor: horizontalRule,
        fontSize: nativeMarkdownTypography.fontSize,
        lineHeight: nativeMarkdownTypography.lineHeight,
        headingFontSizes: nativeMarkdownTypography.headingFontSizes,
        fontFamily: regularFontFamily,
        headingFontFamily: boldFontFamily,
        boldFontFamily,
      },
    };
  }, [
    blockquoteBackground,
    blockquoteBorder,
    body,
    codeBackground,
    codeText,
    horizontalRule,
    link,
    markdownFontSizes,
    mediumFontFamily,
    nativeMarkdownTypography,
    regularFontFamily,
    renderImage,
    strong,
    boldFontFamily,
  ]);
}

export function FileMarkdownPreview(props: {
  readonly cwd: string;
  readonly captured?: boolean;
  readonly environmentId: EnvironmentId;
  readonly markdown: string;
  readonly relativePath: string;
  /** Absent for a file opened from a project draft, which has no thread yet. */
  readonly threadId: ThreadId | null;
  readonly onRefresh?: () => Promise<void> | void;
}) {
  const { body, frontmatter } = useMemo(
    () => parseMarkdownFrontmatter(props.markdown),
    [props.markdown],
  );
  const [isPullRefreshing, setIsPullRefreshing] = useState(false);
  const handlePullToRefresh = useCallback(async () => {
    if (!props.onRefresh) {
      return;
    }
    setIsPullRefreshing(true);
    try {
      await props.onRefresh();
    } finally {
      setIsPullRefreshing(false);
    }
  }, [props.onRefresh]);
  const markdownDirectory = useMemo(
    () => getBrowseDirectoryPath(resolveWorkspaceFilePath(props.cwd, props.relativePath)),
    [props.cwd, props.relativePath],
  );
  const renderImage = useCallback<MarkdownImageRenderer>(
    (image) => {
      const media = resolveMediaSource(image.href, {
        threadId: props.threadId ?? undefined,
        workspaceRoot: markdownDirectory,
        imageEmbed: true,
      });
      if (media?.access === "direct") {
        return null;
      }
      if (
        props.captured ||
        media === null ||
        media.kind !== "image" ||
        media.access === "unavailable"
      ) {
        return <ThreadMarkdownImageUnavailable alt={image.alt} />;
      }
      return (
        <ThreadMarkdownImage
          environmentId={props.environmentId}
          resource={media.resource}
          alt={image.alt}
          srcFragment={media.srcFragment}
          onPressPreview={() => undefined}
        />
      );
    },
    [markdownDirectory, props.environmentId, props.threadId, props.captured],
  );
  const styles = useMarkdownPreviewStyles(renderImage);
  const onLinkPress = useCallback((href: string) => {
    void tryOpenExternalUrl(href, "markdown-link");
  }, []);

  return (
    <ScrollView
      className="flex-1 bg-sheet"
      contentContainerStyle={{ padding: 18 }}
      refreshControl={
        props.onRefresh ? (
          <RefreshControl
            refreshing={isPullRefreshing}
            onRefresh={() => void handlePullToRefresh()}
          />
        ) : undefined
      }
    >
      <View className="mx-auto w-full max-w-[760px]">
        {frontmatter && (frontmatter.entries === null || frontmatter.entries.length > 0) ? (
          <FileFrontmatterPreview
            key={props.relativePath}
            frontmatter={frontmatter}
            styles={styles}
          />
        ) : null}
        {hasNativeSelectableMarkdownText() ? (
          <SelectableMarkdownText
            markdown={body}
            onLinkPress={onLinkPress}
            renderImage={renderImage}
            textStyle={styles.nativeTextStyle}
          />
        ) : (
          <Markdown
            options={{ gfm: true }}
            renderers={styles.renderers}
            styles={styles.styles}
            theme={styles.theme}
          >
            {body}
          </Markdown>
        )}
      </View>
    </ScrollView>
  );
}
