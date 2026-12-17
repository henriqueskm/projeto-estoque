import {
  routeManualStockOutputAction,
  type ManualStockOutputRoute,
} from "@/lib/ai/manual-stock-output-routing";

// "Vendi um 2C": someone telling about a sale. It is read as the same stock
// output command ("baixa 1 do 2C"), so it only ever prepares a preview.
export type SaleReportRoute =
  | { kind: "OUTPUT"; route: Extract<ManualStockOutputRoute, { kind: "ACTION" | "BATCH_ACTION" | "AMBIGUOUS_TARGET" }> }
  // A sale without a clear code or quantity ("vendi mais um desses").
  | { kind: "UNCLEAR" };

const quantityWord = "(?:\\+?\\d{1,10}|um|uma|dois|duas|tres|quatro|cinco|seis|sete|oito|nove|dez)";

const salePrefix = new RegExp(
  "^(?:(?:oi|ola|opa|oba|eba|bom dia|boa tarde|boa noite|boa noticia)[\\s,!.:-]+)*" +
  "(?:(?:hoje|agora(?: ha)?(?: pouco)?|agorinha|eu|nos)[\\s,]+)*" +
  "(?:vendi|vendemos|a gente vendeu|(?:acabei|acabamos|a gente acabou) de vender|(?:consegui|conseguimos) vender|(?:fiz|fizemos) uma venda(?: de| do| da)?)\\b[\\s:,-]*",
  "i",
);

// Reports and questions about past sales are not a new output.
const notASale = /\b(quant[oa]s?|qual|quais|nao|mes|meses|semanas?|anos?|ano passado|media|pedidos?)\b/i;

const asksOutput = /[\s,.;!]*(?:\b(?:e|entao|pode|quero|ja|me)\s+)*\b(?:da|de|dar) (?:a |uma )?(?:baixa|saida)(?: (?:nele|nela|neles|nelas|no estoque|do estoque|pra mim|para mim))*(?: por favor)?[\s.!?]*$/i;

const trailingDetail = /[\s,.;!]*\b(?:hoje(?: de manha| cedo| a tarde)?|ontem|agora(?: ha)?(?: pouco)?|agorinha|por favor|(?:no|na|pelo|pela) (?:mercado ?livre|ml|shopee|site|balcao|loja|whatsapp|whats|zap|telefone|instagram|internet)|(?:pra|para|pro|ao?) (?:um |uma |o |a )?cliente|por (?:r\$ ?)?\d[\d.,]*(?: reais| conto)?)[\s.!]*$/i;

export function routeSaleReport(rawMessage: string): SaleReportRoute | null {
  const message = rawMessage.normalize("NFD").replace(/[\u0300-\u036f]/g, "").trim();
  const prefix = salePrefix.exec(message);
  if (!prefix || notASale.test(message)) return null;

  let body = message.slice(prefix[0].length).replace(asksOutput, "");
  if (body.includes("?")) return null;
  for (let previous = ""; previous !== body;) {
    previous = body;
    body = body.replace(trailingDetail, "");
  }

  // "1 2C e 2 1B" -> "1 do 2C e 2 do 1B", the form the output list understands.
  body = body.trim().replace(
    new RegExp("(^|[,;\\n]\\s*|\\be\\s+)(" + quantityWord + ")\\s+(?=[a-z]*[-/ ]?\\d)", "gi"),
    "$1$2 do ",
  );
  // "Vendi o 2C" without a number means one.
  if (!new RegExp("^(?:mais\\s+)?" + quantityWord + "\\b", "i").test(body)) {
    body = `1 do ${body.replace(/^(?:o|a)\s+/i, "")}`;
  }

  const route = routeManualStockOutputAction(`Baixa ${body}`);
  if (route.kind === "BATCH_ACTION") return { kind: "OUTPUT", route };
  if (route.kind === "ACTION" && /\d/.test(route.request.targetQuery)) return { kind: "OUTPUT", route };
  if (route.kind === "AMBIGUOUS_TARGET") return { kind: "OUTPUT", route };
  return { kind: "UNCLEAR" };
}
