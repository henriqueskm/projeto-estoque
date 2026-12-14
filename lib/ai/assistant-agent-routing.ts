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

export function isOpenAnalysisQuestion(message: string) {
  const normalized = normalize(message);
  if (normalized.length < 8) return false;
  if (operationWithQuantity.test(normalized) && !/\b(media|mensal|por mes|minim)/.test(normalized)) return false;
  return analysisPatterns.some((pattern) => pattern.test(normalized));
}
