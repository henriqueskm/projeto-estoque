// Open analytical questions ("which minimums should I adjust?", "what is the
// monthly average?") do not fit the fixed query kinds, so they go straight to
// the read-only agent instead of being forced into a narrow deterministic answer.
function normalize(message: string) {
  return message.normalize("NFD").replace(/[̀-ͯ]/g, "").toLocaleLowerCase("pt-BR").trim();
}

const analysisPatterns = [
  /\bmedias?\b/,
  /\bmensa(l|is)\b/,
  /\bpor (mes|semana|dia)\b/,
  /\btendencia/,
  /\bprevis(ao|oes)\b|\bproje(cao|coes|tar)\b/,
  /\b(voce acha|o que (voce )?acha|recomenda|sugere|sugest(ao|oes)|deveria|devo)\b/,
  /\bajust\w*\b.{0,40}\bminim/,
  /\bminim\w*\b.{0,40}\bajust/,
  /\banalis(e|ar|a)\b/,
  /\b(quanto tempo|quantos dias|quantas semanas|quantos meses)\b.{0,40}\b(dura|aguenta|acaba|cobre|da pra|da para)\b/,
  /\b(dura|aguenta|acaba|cobre)\b.{0,30}\b(quantos dias|quanto tempo|quantas semanas|quantos meses|ate quando)\b/,
  /\bgiro\b|\bcobertura\b/,
  /\bpor que\b|\bporque\b.{0,10}\?/,
  /\bcompar\w*\b.{0,40}\b(meses|mes passado|ano|periodo|itens|codigos|modelos)\b/,
];

// "Devo dar baixa 2 do 1B" is an operation with a quantity, not an analysis.
const operationWithQuantity = /\b(baixa|baixar|baixe|saida|entrada|lancar|lance|montar|monte|desmontar|desmonte|retirar|retire|tirar|tire)\b.*\d|\d.*\b(baixa|baixar|baixe|saida|entrada|lancar|lance|montar|monte|desmontar|desmonte|retirar|retire|tirar|tire)\b/;

// Marks a free-text answer written by the agent in the conversation context.
export const assistantAgentAnswerIntent = "agent_answer";

// After an agent answer, short follow-ups that lean on it ("e o 2A?", "e no mês
// passado?", "desses, qual vende mais?", "por quê?") go back to the agent, which
// sees the recent conversation. A full new question keeps the fast routes.
const followUpStart = /^(e|mas e|e quanto|e se|e pra|e para|e no|e na|e nos|e nas|e o|e a|e os|e as|e do|e da|e dos|e das|e em|e com|e sem|e quais|e qual|e quantos|e quantas|e agora|agora|so|somente|apenas|tambem|alem disso|entao|ok e|certo e|beleza e)\b/;
const followUpReference = /\b(isso|disso|nisso|esse|essa|esses|essas|desse|dessa|desses|dessas|nesse|nessa|nesses|nessas|deles|delas|dele|dela|eles|elas|acima|anterior|mesmo|mesma|mesmos|mesmas|lista|tabela|resposta|ultimo|ultima)\b/;
const followUpShortQuestion = /^(por que|porque|como assim|qual deles|quais deles|qual mais|quais mais|e ai|detalha|detalhe|explica|explique|resume|resuma|ordena|ordene|so os|so as)\b/;

export function isAgentFollowUp(message: string, lastIntent: string | null) {
  // "Só os da 41361" after a ready-pickup card is also the agent's to adjust.
  if (lastIntent !== assistantAgentAnswerIntent && lastIntent !== "safisa_ready_pickup") return false;
  const normalized = normalize(message).replace(/[?!.,;:]+/g, " ").replace(/\s+/g, " ").trim();
  if (!normalized || normalized.length > 160) return false;
  if (operationWithQuantity.test(normalized)) return false;
  return followUpStart.test(normalized) || followUpShortQuestion.test(normalized) ||
    (normalized.length <= 80 && followUpReference.test(normalized));
}

// Only action forms: "pedidos parcialmente retirados" and "busca o pedido" are lookups.
const pickupVerb = /\b(retir(a|ar|e|ei|amos|ou)|peg(a|ar|ue|uei|amos|ou)|busquei|buscamos|buscou|marc(a|ar|ei)\b.*\bretirad[oa]s?|marque\b.*\bretirad[oa]s?)\b/;
const entryVerb = /\b(entrada|lanc(a|ar|o)|lance|jog(a|ar|ue)|coloc(a|ar)|coloque|poe|bota|marc(a|ar)|marque)\b/;
const questionStart = /^(pedidos|itens|o que|oque|quais?|quanto|quantos|quantas|quando|tem|existe|alg(o|um|uma)|(me )?(mostr|list)\w*)\b/;
const supplierOrderReference = /\b(pedidos?|negociac(ao|oes)|safisa|fornecedor)\b|\b(da|do|das|dos) \d{4,6}\b/;

// "Retira tudo que está pronto", "já peguei os da 41361", "dá entrada no que
// ficou pronto": picking up ready supplier items, in any wording. The agent
// reads it and prepares the preview. "Kit pronto" is a product, not a state.
export function mentionsReadyItems(message: string) {
  return /\bpront[oa]s?\b/.test(withoutReadyProducts(message));
}

function withoutReadyProducts(message: string) {
  return normalize(message).replace(/\b(kits?|conjuntos?) pront[oa]s?\b/g, "conjunto");
}

export function isReadyPickupRequest(message: string) {
  const normalized = withoutReadyProducts(message);
  if (questionStart.test(normalized) || /\b(falt\w*|cancel\w*|nao)\b/.test(normalized)) return false;
  if (mentionsReadyItems(message) && (pickupVerb.test(normalized) || entryVerb.test(normalized))) return true;
  return pickupVerb.test(normalized) && supplierOrderReference.test(normalized);
}

export function isOpenAnalysisQuestion(message: string) {
  const normalized = normalize(message);
  if (normalized.length < 8) return false;
  if (operationWithQuantity.test(normalized) && !/\b(media|mensal|por mes|minim)/.test(normalized)) return false;
  return analysisPatterns.some((pattern) => pattern.test(normalized));
}
