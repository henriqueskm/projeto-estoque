import { Fragment, type ReactNode } from "react";
import {
  parseMarkdownBlocks,
  tableColumnAlignment,
  unescapeMarkdown,
  type MarkdownTableBlock,
  type TableAlignment,
} from "@/lib/assistant-markdown";

const inlineMarkdownPattern =
  /(\*\*[^*\n]+\*\*|\[[^\]\n]+\]\([^\s)]+\))/g;
const markdownLinkPattern = /^\[([^\]\n]+)\]\(([^\s)]+)\)$/;

function getSafeLink(value: string) {
  try {
    const url = new URL(value);

    if (
      (url.protocol !== "https:" && url.protocol !== "http:") ||
      url.username ||
      url.password
    ) {
      return null;
    }

    return url.toString();
  } catch {
    return null;
  }
}

function renderInlineMarkdown(value: string, keyPrefix: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  let cursor = 0;
  let tokenIndex = 0;

  for (const match of value.matchAll(inlineMarkdownPattern)) {
    const matchIndex = match.index ?? 0;
    const token = match[0];

    if (matchIndex > cursor) {
      nodes.push(value.slice(cursor, matchIndex));
    }

    if (token.startsWith("**") && token.endsWith("**")) {
      nodes.push(
        <strong key={`${keyPrefix}-strong-${tokenIndex}`} className="font-black">
          {token.slice(2, -2)}
        </strong>,
      );
    } else {
      const linkMatch = token.match(markdownLinkPattern);
      const safeHref = linkMatch ? getSafeLink(linkMatch[2]) : null;

      nodes.push(
        safeHref && linkMatch ? (
          <a
            key={`${keyPrefix}-link-${tokenIndex}`}
            href={safeHref}
            target="_blank"
            rel="noopener noreferrer"
            className="nk-focus font-bold text-violet-800 underline decoration-violet-300 underline-offset-2 hover:text-violet-950"
          >
            {linkMatch[1]}
          </a>
        ) : (
          token
        ),
      );
    }

    cursor = matchIndex + token.length;
    tokenIndex += 1;
  }

  if (cursor < value.length) {
    nodes.push(value.slice(cursor));
  }

  return nodes;
}

const alignmentClass: Record<TableAlignment, string> = {
  left: "text-left",
  center: "text-center",
  right: "text-right tabular-nums",
};

// "Cód. 1 · MBF-015" → code on the first line, model smaller below, so the
// first column stays narrow on phones.
function renderRowLabel(value: string, key: string) {
  const separator = value.match(/\s+[·—–]\s+|\s+-\s+/);
  if (!separator || separator.index === undefined) return renderInlineMarkdown(value, key);
  const main = value.slice(0, separator.index);
  const detail = value.slice(separator.index + separator[0].length);
  return (
    <>
      <span className="block whitespace-nowrap">{renderInlineMarkdown(main, `${key}-main`)}</span>
      <span className="block text-xs leading-4 font-semibold text-text-muted">
        {renderInlineMarkdown(detail, `${key}-detail`)}
      </span>
    </>
  );
}

function renderTable(block: MarkdownTableBlock, blockIndex: number) {
  const alignments = block.header.map((_, columnIndex) => tableColumnAlignment(block, columnIndex));

  return (
    <div
      key={`table-${blockIndex}`}
      className="-mx-1 max-w-full overflow-x-auto rounded-xl border border-border-neutral bg-surface"
      role="region"
      aria-label="Tabela"
      tabIndex={0}
    >
      <table className="w-full border-collapse text-[0.8125rem] leading-5 sm:text-sm">
        <thead className="bg-brand-charcoal text-white">
          <tr>
            {block.header.map((cell, columnIndex) => (
              <th
                key={`table-${blockIndex}-h-${columnIndex}`}
                scope="col"
                className={`px-1.5 py-2 align-bottom text-xs leading-4 font-black sm:px-2.5 sm:text-sm ${alignmentClass[alignments[columnIndex]]} ${
                  columnIndex === 0 ? "sticky left-0 z-10 bg-brand-charcoal" : ""
                }`}
              >
                {renderInlineMarkdown(unescapeMarkdown(cell), `table-${blockIndex}-h-${columnIndex}`)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {block.rows.map((row, rowIndex) => (
            <tr
              key={`table-${blockIndex}-r-${rowIndex}`}
              className="border-t border-border-neutral/70 odd:bg-surface even:bg-app-background"
            >
              {row.map((cell, columnIndex) => {
                const Cell = columnIndex === 0 ? "th" : "td";
                return (
                  <Cell
                    key={`table-${blockIndex}-r-${rowIndex}-${columnIndex}`}
                    {...(columnIndex === 0 ? { scope: "row" } : {})}
                    className={`px-1.5 py-2 align-top first:pl-2.5 last:pr-2.5 sm:px-2.5 ${alignmentClass[alignments[columnIndex]]} ${
                      columnIndex === 0
                        ? "sticky left-0 z-10 min-w-[6rem] bg-inherit font-bold text-text-primary"
                        : "whitespace-nowrap"
                    }`}
                  >
                    {columnIndex === 0
                      ? renderRowLabel(unescapeMarkdown(cell), `table-${blockIndex}-r-${rowIndex}`)
                      : renderInlineMarkdown(
                          unescapeMarkdown(cell),
                          `table-${blockIndex}-r-${rowIndex}-${columnIndex}`,
                        )}
                  </Cell>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function renderParagraph(lines: string[], blockIndex: number) {
  return (
    <p key={`paragraph-${blockIndex}`}>
      {lines.map((line, lineIndex) => (
        <Fragment key={`paragraph-${blockIndex}-line-${lineIndex}`}>
          {lineIndex > 0 ? <br /> : null}
          {renderInlineMarkdown(unescapeMarkdown(line), `paragraph-${blockIndex}-${lineIndex}`)}
        </Fragment>
      ))}
    </p>
  );
}

export function AssistantMessageContent({ content }: { content: string }) {
  const blocks = parseMarkdownBlocks(content);

  return (
    <div className="space-y-2 break-words [overflow-wrap:anywhere]">
      {blocks.map((block, blockIndex) => {
        if (block.type === "paragraph") {
          return renderParagraph(block.lines, blockIndex);
        }

        if (block.type === "table") {
          return renderTable(block, blockIndex);
        }

        if (block.type === "heading") {
          return (
            <p key={`heading-${blockIndex}`} className="pt-1 font-black text-text-primary">
              {renderInlineMarkdown(unescapeMarkdown(block.text), `heading-${blockIndex}`)}
            </p>
          );
        }

        const List = block.type === "ordered-list" ? "ol" : "ul";

        return (
          <List
            key={`${block.type}-${blockIndex}`}
            className={`${
              block.type === "ordered-list" ? "list-decimal" : "list-disc"
            } space-y-1 pl-5`}
          >
            {block.items.map((item, itemIndex) => (
              <li key={`${block.type}-${blockIndex}-${itemIndex}`}>
                {renderInlineMarkdown(
                  unescapeMarkdown(item),
                  `${block.type}-${blockIndex}-${itemIndex}`,
                )}
              </li>
            ))}
          </List>
        );
      })}
    </div>
  );
}
