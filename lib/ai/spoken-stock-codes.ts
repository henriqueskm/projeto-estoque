// Codes are a number plus a letter (1H, 2A). Spoken after a quantity they come
// out of the transcription broken: "um 1H" becomes "um H" and "um 2A" becomes
// "1, 2A", which reads as two codes. These rules put quantity and code back.
const numberWords: Record<string, number> = {
  um: 1, uma: 1, dois: 2, duas: 2, tres: 3, quatro: 4, cinco: 5, seis: 6,
  sete: 7, oito: 8, nove: 9, dez: 10, onze: 11, doze: 12,
};
const numberWord = "um|uma|dois|duas|tr[eê]s|quatro|cinco|seis|sete|oito|nove|dez|onze|doze";
const quantity = `(?:\\d{1,4}|${numberWord})`;
const code = "\\d{1,2}[a-z]{1,2}";
const pair = `(${quantity})\\s*,\\s*(${code})`;

const operationCommand = /^(\s*(?:(?:por favor|agora|ent[aã]o)[\s,]+)*(?:(?:quero|preciso|pode|vamos|eu|hoje)\s+)*(?:d[êeáa]r?\s+(?:uma\s+)?(?:entrada|sa[íi]da|baixa)|entrada|sa[íi]da|(?:registr|lan[cç]|adicion|coloc|coloqu|bot|retir|tir|baix|mont|desmont|vend)[a-zà-ú]*(?:\s+(?:uma\s+)?(?:entrada|sa[íi]da|baixa))?)\s+(?:(?:em|de|do|da|no|na)\s+)?)([\s\S]+)$/iu;
const courtesy = /(?:[\s,]*(?:pra mim|para mim|por favor|(?:no|do) estoque|agora|hoje))*[\s.!?]*$/iu;
const pairList = new RegExp(`^${pair}(?:\\s*(?:,|;|\\be\\b)\\s*${pair})*$`, "iu");
const loneCodeOfOne = /^1[a-z]$/iu;

function toNumber(value: string) {
  return numberWords[value.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase()] ?? Number(value);
}

function joinPairs(value: string) {
  return value.replace(new RegExp(pair, "giu"), (_match, amount: string, itemCode: string) =>
    `${toNumber(amount)} do ${itemCode.toUpperCase()}`);
}

// "Dê entrada em 1, 2A" is one unit of 2A: an operation needs a quantity, so it
// can never mean the codes 1 and 2A. Other messages are left alone.
export function separateQuantityFromCode(message: string) {
  const command = operationCommand.exec(message);
  if (!command) return message;
  const [, prefix, rest] = command;
  const ending = courtesy.exec(rest)?.[0] ?? "";
  const items = rest.slice(0, rest.length - ending.length);
  return pairList.test(items) ? `${prefix}${joinPairs(items)}${ending}` : message;
}

export function normalizeSpokenStockCodes(transcript: string) {
  // "MBF-015 100 kit": "sem kit" heard as a number, right after a servo model.
  const withoutKit = transcript.replace(
    /(\b[a-z]{2,4}[\s-]*\d{2,3})\s+(?:100|cem|sen)\s+kit\b/giu,
    "$1 sem kit",
  );
  // Only a capital letter alone is a letter name: "um a mais" is not a code.
  const joined = withoutKit.replace(
    new RegExp(`(?<![\\p{L}\\d,./-])(${numberWord}|[1-9]|1[0-2])[\\s-]+([A-Z])(?![\\p{L}\\d'’-])`, "gu"),
    (_match, amount: string, letter: string) => `${toNumber(amount)}${letter}`,
  ).replace(
    new RegExp(`(?<![\\p{L}\\d])(${numberWord})[\\s-]+([A-Z])(?![\\p{L}\\d'’-])`, "giu"),
    (match, amount: string, letter: string) => letter === letter.toUpperCase() ? `${toNumber(amount)}${letter}` : match,
  );

  // A bare answer to "qual item e quantas unidades?": "Um, um H."
  const bare = new RegExp(`^(\\s*(?:${numberWord})\\s*,\\s*${code})([\\s.!]*)$`, "iu").exec(joined);
  if (bare) return `${joinPairs(bare[1].trim())}${bare[2]}`;

  // "Dê entrada em um H": both "1H" and "um 1H" mean one unit; the preview shows it.
  const command = operationCommand.exec(joined);
  if (command) {
    const [, prefix, rest] = command;
    const ending = courtesy.exec(rest)?.[0] ?? "";
    const item = rest.slice(0, rest.length - ending.length);
    if (loneCodeOfOne.test(item)) return `${prefix}1 do ${item.toUpperCase()}${ending}`;
  }
  return separateQuantityFromCode(joined);
}
