export const diceTypes = Object.freeze([
  ["ability", "Способность", "ABILITY"],
  ["proficiency", "Мастерство", "PROFICIENCY"],
  ["boost", "Усиление (Boost)", "BOOST"],
  ["difficulty", "Сложность", "DIFFICULTY"],
  ["challenge", "Испытание", "CHALLENGE"],
  ["setback", "Помеха", "SETBACK"],
  ["force", "Сила", "FORCE"],
]);

export const resultTypes = Object.freeze([
  ["success", "Успех"], ["failure", "Провал"], ["advantage", "Преимущество"], ["threat", "Угроза"],
  ["triumph", "Триумф"], ["despair", "Отчаяние"], ["light", "Светлая сторона"], ["dark", "Тёмная сторона"],
]);
const resultLabels = new Map(resultTypes);

export function fixedSymbolLabels(results) {
  return results.flatMap(({ type, value, negative }) => {
    const label = resultLabels.get(type?.toLowerCase());
    return label && value ? [`${negative ? "−" : "+"}${value} ${label}`] : [];
  });
}

export function symbols(values) {
  return resultTypes.flatMap(([id, label]) => {
    const count = values?.[id];
    return count ? [{ id, label, count }] : [];
  });
}

export function diceFaces(roll, config) {
  return roll.dice.flatMap(die => {
    const type = diceTypes.find(([, , native]) => die.constructor.name === `${native[0]}${native.slice(1).toLowerCase()}Die`);
    if (!type) return [];
    const [id, label, native] = type;
    return die.results.filter(face => face.active !== false && !face.discarded).map(face => {
      const official = config[`${native}_RESULTS`]?.[face.result];
      const glyphs = symbols(face.ffg ?? official);
      return { id, label, number: face.result, image: official?.image ?? config[`${native}_ICON`], glyphs };
    });
  });
}
