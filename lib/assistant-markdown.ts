// Parses the small Markdown subset the Assistant uses: paragraphs, lists,
// "###" headings and tables (header, |---| separator, rows).
export type MarkdownListBlock = {
  type: "unordered-list" | "ordered-list";
  items: string[];
};

export type TableAlignment = "left" | "center" | "right";

export type MarkdownTableBlock = {
  type: "table";
  header: string[];
  alignments: TableAlignment[];
  rows: string[][];
};

export type MarkdownBlock =
  | { type: "paragraph"; lines: string[] }
  | { type: "heading"; text: string }
  | MarkdownListBlock
  | MarkdownTableBlock;

const unorderedListPattern = /^\s*[-*+]\s+(.+)$/;
const orderedListPattern = /^\s*\d+[.)]\s+(.+)$/;
const headingPattern = /^\s*#{1,6}\s+(.+?)\s*#*\s*$/;
const tableRowPattern = /^\s*\|.*\|\s*$/;
const tableSeparatorCellPattern = /^:?-{1,}:?$/;
const numericCellPattern = /^[-+]?[\d.,]+\s*%?$/;

// Markdown escapes like \* or \| are shown as the plain character.
export function unescapeMarkdown(value: string) {
  return value.replace(/\\([\\`*_{}[\]()#+\-.!|>~])/g, "$1");
}

function splitTableRow(line: string) {
  const cells: string[] = [];
  let current = "";
  const inner = line.trim().replace(/^\|/, "").replace(/\|$/, "");
  for (let index = 0; index < inner.length; index += 1) {
    const char = inner[index];
    if (char === "\\" && inner[index + 1] === "|") {
      current += "|";
      index += 1;
    } else if (char === "|") {
      cells.push(current.trim());
      current = "";
    } else {
      current += char;
    }
  }
  cells.push(current.trim());
  return cells;
}

function parseTableSeparator(line: string): TableAlignment[] | null {
  if (!tableRowPattern.test(line)) return null;
  const cells = splitTableRow(line);
  if (!cells.every((cell) => tableSeparatorCellPattern.test(cell.replace(/\s+/g, "")))) return null;
  return cells.map((cell) => {
    const compact = cell.replace(/\s+/g, "");
    if (compact.startsWith(":") && compact.endsWith(":")) return "center";
    if (compact.endsWith(":")) return "right";
    return "left";
  });
}

export function parseMarkdownBlocks(content: string): MarkdownBlock[] {
  const blocks: MarkdownBlock[] = [];
  let paragraphLines: string[] = [];
  let currentListType: MarkdownListBlock["type"] | null = null;
  let currentListItems: string[] = [];

  function flushParagraph() {
    if (paragraphLines.length > 0) {
      blocks.push({ type: "paragraph", lines: paragraphLines });
      paragraphLines = [];
    }
  }

  function flushList() {
    if (currentListType && currentListItems.length > 0) {
      blocks.push({ type: currentListType, items: currentListItems });
      currentListType = null;
      currentListItems = [];
    }
  }

  const lines = content.replace(/\r\n?/g, "\n").split("\n");

  for (let lineIndex = 0; lineIndex < lines.length; lineIndex += 1) {
    const line = lines[lineIndex];

    // Table: a header row, a separator row (|---|:---:|) and body rows.
    const separator =
      tableRowPattern.test(line) && lineIndex + 1 < lines.length
        ? parseTableSeparator(lines[lineIndex + 1])
        : null;
    if (separator) {
      flushParagraph();
      flushList();
      const header = splitTableRow(line);
      const rows: string[][] = [];
      lineIndex += 2;
      while (lineIndex < lines.length && tableRowPattern.test(lines[lineIndex])) {
        rows.push(splitTableRow(lines[lineIndex]));
        lineIndex += 1;
      }
      lineIndex -= 1;
      const width = header.length;
      blocks.push({
        type: "table",
        header,
        alignments: Array.from({ length: width }, (_, index) => separator[index] ?? "left"),
        rows: rows.map((row) => Array.from({ length: width }, (_, index) => row[index] ?? "")),
      });
      continue;
    }

    const heading = line.match(headingPattern)?.[1];
    if (heading) {
      flushParagraph();
      flushList();
      blocks.push({ type: "heading", text: heading });
      continue;
    }

    if (!line.trim()) {
      flushParagraph();
      flushList();
      continue;
    }

    const unorderedItem = line.match(unorderedListPattern)?.[1];
    const orderedItem = line.match(orderedListPattern)?.[1];
    const listType = unorderedItem
      ? "unordered-list"
      : orderedItem
        ? "ordered-list"
        : null;
    const listItem = unorderedItem ?? orderedItem;

    if (listType && listItem) {
      flushParagraph();

      if (currentListType !== listType) {
        flushList();
        currentListType = listType;
      }

      currentListItems.push(listItem);
      continue;
    }

    flushList();
    paragraphLines.push(line);
  }

  flushParagraph();
  flushList();

  return blocks;
}

export function tableColumnAlignment(block: MarkdownTableBlock, columnIndex: number): TableAlignment {
  const declared = block.alignments[columnIndex];
  if (declared !== "left") return declared;
  // Models often forget ":" in the separator; right-align numeric columns anyway.
  const values = block.rows.map((row) => row[columnIndex].replace(/\*\*/g, "").trim()).filter(Boolean);
  return values.length > 0 && values.every((value) => numericCellPattern.test(value)) ? "right" : "left";
}
