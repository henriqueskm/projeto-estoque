import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { parseMarkdownBlocks, tableColumnAlignment, unescapeMarkdown } from "../lib/assistant-markdown.ts";

const answer = [
  "Henrique, para um **pedido grande**, eu priorizaria:",
  "",
  "### Servos",
  "| Servo | Saídas 3 meses | Estoque | Comprar |",
  "|---|---:|---|---|",
  "| Cód. 1 · MBF-015 | 55 | 16 | **11** |",
  "| Cód. 10 · MC-040 | 47 | 10 | **10** |",
  "| Cód. 11INV | 9 | 3 |",
  "",
  "\\* Setembro a novembro.",
  "- Confirme as retiradas pendentes.",
].join("\n");

test("tabela Markdown vira bloco de tabela com alinhamento e linhas completas", () => {
  const blocks = parseMarkdownBlocks(answer);
  assert.deepEqual(blocks.map((block) => block.type), ["paragraph", "heading", "table", "paragraph", "unordered-list"]);
  const table = blocks[2];
  assert.deepEqual(table.header, ["Servo", "Saídas 3 meses", "Estoque", "Comprar"]);
  assert.deepEqual(table.alignments, ["left", "right", "left", "left"]);
  assert.equal(table.rows.length, 3);
  assert.deepEqual(table.rows[2], ["Cód. 11INV", "9", "3", ""], "linha curta é completada");
  assert.equal(tableColumnAlignment(table, 0), "left");
  assert.equal(tableColumnAlignment(table, 1), "right");
  assert.equal(tableColumnAlignment(table, 2), "right", "coluna numérica alinha à direita mesmo sem ':'");
  assert.equal(tableColumnAlignment(table, 3), "right", "negrito em número continua numérico");
  assert.equal(blocks[1].text, "Servos");
});

test("escapes de Markdown aparecem como o caractere", () => {
  assert.equal(unescapeMarkdown("\\* Setembro \\| outubro"), "* Setembro | outubro");
  assert.equal(unescapeMarkdown("sem escape"), "sem escape");
});

test("linhas com | sem separador continuam texto e a tela usa a tabela", () => {
  assert.deepEqual(parseMarkdownBlocks("a | b | c\n| x |").map((block) => block.type), ["paragraph"]);
  const component = readFileSync(new URL("../components/assistant-message-content.tsx", import.meta.url), "utf8");
  assert.match(component, /block\.type === "table"/);
  assert.match(component, /overflow-x-auto/);
  assert.match(component, /scope="col"/);
});
