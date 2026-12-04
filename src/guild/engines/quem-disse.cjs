// Quem disse?: five lines a day, and the member points at who said each one among the party.
// QUOTES holds only real lines, with where each came from. A line may carry a clip of the moment in the
// episode ({ episode: id, start, end } in seconds): the page then plays it from the episode's own audio.
const { seeded, shuffle, dayNumber, fail, episodes } = require("./common.cjs");

const PER_RIGHT = 2;
const ROUNDS = 5;
const PARTY = [
  { key: "bron", name: "Bron", title: "O Bárbaro" },
  { key: "troah", name: "Troah", title: "O Bardo" },
  { key: "kavartu", name: "Kavartu", title: "O Desenhista" },
  { key: "tiamat", name: "Tiamat", title: "O Careca" },
  { key: "aldabonero", name: "Aldabonero", title: "O Colecionador" },
  { key: "baldur", name: "Baldur", title: "O Paladino" },
  { key: "lusa", name: "Lusa", title: "A Druida" },
];
// To add a line: { line, who: a PARTY key, source: 'DC 123', clip: { episode: 139, start: 1520, end: 1531 } }.
const QUOTES = [
  {
    line: "Resolve primeiro, pergunta depois.",
    who: "bron",
    source: "Lema oficial da party",
  },
  {
    line: "Toda história fica melhor com trilha sonora.",
    who: "troah",
    source: "Lema oficial da party",
  },
  {
    line: "Se não tem ilustração, não aconteceu.",
    who: "kavartu",
    source: "Lema oficial da party",
  },
  {
    line: "Guarda tudo. Absolutamente tudo.",
    who: "aldabonero",
    source: "Lema oficial da party",
  },
  {
    line: "Escudo erguido e opinião formada.",
    who: "baldur",
    source: "Lema oficial da party",
  },
  {
    line: "Fala com a natureza e com o chat.",
    who: "lusa",
    source: "Lema oficial da party",
  },
  {
    line: "O dragão que dá nome à guilda.",
    who: "tiamat",
    source: "Lema oficial da party",
  },
].filter((quote) => PARTY.some((hero) => hero.key === quote.who));

const hero = (key) => PARTY.find((item) => item.key === key);

module.exports = {
  key: "quem-disse",
  xp: PER_RIGHT * ROUNDS,
  puzzle(day, ctx) {
    const random = seeded("quem-disse:" + day);
    const lines = shuffle(QUOTES, random).slice(0, ROUNDS);
    const needsAudio = lines.some((quote) => quote.clip);
    const audio = {};
    if (needsAudio) for (const ep of episodes(ctx)) audio[ep.id] = ep.audio;
    return {
      n: dayNumber(day),
      rounds: lines.map((quote) => {
        const options = shuffle(
          [quote.who].concat(
            shuffle(
              PARTY.filter((item) => item.key !== quote.who),
              random,
            )
              .slice(0, 3)
              .map((item) => item.key),
          ),
          random,
        );
        const clip =
          quote.clip && audio[quote.clip.episode]
            ? {
                audio: audio[quote.clip.episode],
                start: quote.clip.start,
                end: quote.clip.end,
              }
            : null;
        return {
          line: quote.line,
          source: quote.source,
          clip,
          options,
          answer: options.indexOf(quote.who),
        };
      }),
    };
  },
  start(puzzle) {
    return { puzzle, picks: [] };
  },
  move(state, move) {
    const round =
      state.puzzle.rounds[state.picks.length] ||
      fail("As falas de hoje já acabaram.");
    const pick = Number(move && move.answer);
    if (!Number.isInteger(pick) || pick < 0 || pick >= round.options.length)
      fail("Escolha um dos aventureiros.");
    state.picks.push(pick);
    return { right: pick === round.answer, answer: round.answer };
  },
  result(state) {
    const total = state.puzzle.rounds.length;
    const score = state.picks.filter(
      (pick, i) => pick === state.puzzle.rounds[i].answer,
    ).length;
    const finished = state.picks.length >= total;
    return { finished, score, total, xp: finished ? score * PER_RIGHT : 0 };
  },
  view(state) {
    const rounds = state.puzzle.rounds;
    const people = (keys) =>
      keys.map((key) => hero(key) || { key, name: key, title: "" });
    const current = rounds[state.picks.length];
    return {
      n: state.puzzle.n,
      total: rounds.length,
      perRight: PER_RIGHT,
      current: current
        ? {
            line: current.line,
            clip: current.clip,
            options: people(current.options),
          }
        : null,
      answered: state.picks.map((pick, i) => ({
        line: rounds[i].line,
        source: rounds[i].source,
        clip: rounds[i].clip,
        options: people(rounds[i].options),
        pick,
        answer: rounds[i].answer,
      })),
    };
  },
};
