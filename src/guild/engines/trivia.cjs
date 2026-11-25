// Trívia do Episódio: five questions a day, drawn from the podcast's own episode data (the highlights in
// each description, the guests, dates and series). Only episodes out before the day count, so a new
// release never changes a puzzle already being played.
const {
  seeded,
  shuffle,
  dayNumber,
  dayStart,
  fold,
  fail,
  episodes,
} = require("./common.cjs");

const PER_RIGHT = 3;
const SERIES = [
  ["Leitura de Pergaminhos", /leitura de pergaminhos/i],
  ["Rapidinhas do Careca", /rapidinhas/i],
  ["Especial de RPG", /especial de rpg/i],
  ["Indicareca", /indicareca/i],
  ["Decifrando", /decifrando/i],
  ["Na Taverna", /na taverna/i],
];

const numberOf = (raw) => {
  const match = /DC\s*(\d+)/i.exec(raw);
  return match ? Number(match[1]) : null;
};
// Old and new title styles ("DC 283 - Leitura de Pergaminhos - X", "X | DC 348") lose the number, the series label
// and the guests, which would give the answers away.
const LABELS =
  /^(leitura de pergaminhos|rapidinhas do careca|rapidinhas|especial de rpg|indicareca|decifrando|na taverna|quest|montando a ficha|contos de taverna)$/i;
const titleOf = (raw) =>
  raw
    .split(/\s+[|\-–—]\s+/)
    .map((part) => part.trim())
    .filter(
      (part) => part && !/^DC\s*[\d.]+$/i.test(part) && !LABELS.test(part),
    )
    .join(" — ")
    .replace(
      /^(leitura de pergaminhos|rapidinhas do careca|especial de rpg|indicareca|decifrando|na taverna|quest)\s*:\s*/i,
      "",
    )
    .replace(/\s+feat\.?\s+.*$/i, "")
    .replace(/\s+/g, " ")
    .replace(/[\s—–-]+$/, "")
    .trim();
const STOP = [
  "ENTRE",
  "SOBRE",
  "COMO",
  "PARA",
  "QUANDO",
  "DEPOIS",
  "ANTES",
  "TODOS",
  "TEMPOS",
  "GUILDA",
  "DRAGAO",
  "CARECA",
  "EPISODIO",
];
// Words long enough to give an episode away when a highlight repeats them.
const telling = (text) =>
  fold(text)
    .split(/[^A-Z0-9]+/)
    .filter((word) => word.length >= 6 && STOP.indexOf(word) < 0);
const seriesOf = (raw) => {
  for (const [name, match] of SERIES) if (match.test(raw)) return name;
  return "";
};
function highlights(summary) {
  const lines = summary.split("\n").map((line) => line.trim());
  const start = lines.findIndex((line) =>
    /destaques do epis[oó]dio/i.test(line),
  );
  if (start < 0) return [];
  const list = [];
  for (let i = start + 1; i < lines.length; i++) {
    if (!/^[•\-–]/.test(lines[i])) {
      if (list.length) break;
      continue;
    }
    const text = lines[i].replace(/^[•\-–]\s*/, "").trim();
    // Full sentences only, and none of the sign-off lines every episode has.
    if (
      text.length >= 30 &&
      text.length <= 170 &&
      /^[A-ZÁÉÍÓÚÂÊÔÃÕÇ"“]/.test(text) &&
      !/convite|link|descrição|inscrev|apoi/i.test(text)
    )
      list.push(text);
  }
  return list;
}
// Highlights that do not repeat the episode's own title.
const fair = (ep) => {
  const words = telling(titleOf(ep.title));
  return highlights(ep.summary).filter(
    (text) => !telling(text).some((word) => words.indexOf(word) >= 0),
  );
};
const guestsOf = (ep) =>
  ep.guests.map((name) => name.split(",")[0].trim()).filter(Boolean);
const card = (ep) => ({
  id: ep.id,
  number: numberOf(ep.title),
  title: titleOf(ep.title),
  audio: ep.audio,
});

function draw(random, list, count, except) {
  const out = [];
  for (const item of shuffle(list, random)) {
    if (out.length === count) break;
    if (!except(item, out)) out.push(item);
  }
  return out;
}

module.exports = {
  key: "trivia",
  xp: PER_RIGHT * 5,
  puzzle(day, ctx) {
    const random = seeded("trivia:" + day);
    const pool = episodes(ctx).filter(
      (ep) => Date.parse(ep.date) < dayStart(day) && titleOf(ep.title),
    );
    if (pool.length < 8)
      fail(
        "A Trívia não conseguiu falar com o arquivo de episódios agora. Tente de novo daqui a pouco.",
      );
    const sameTitle = (a, list) =>
      list.some(
        (b) =>
          b.id === a.id || fold(titleOf(b.title)) === fold(titleOf(a.title)),
      );
    const episodeOptions = (right, count) =>
      shuffle(
        [right].concat(
          draw(random, pool, count - 1, (ep, out) =>
            sameTitle(ep, out.concat([right])),
          ),
        ),
        random,
      );
    const questions = [];

    // Three highlights: which episode was it?
    const withHighlights = pool.filter((ep) => fair(ep).length);
    for (const ep of draw(random, withHighlights, 3, (item, out) =>
      sameTitle(item, out),
    )) {
      const list = fair(ep);
      const options = episodeOptions(ep, 4);
      questions.push({
        kind: "destaque",
        q: "Em qual episódio aconteceu isto?",
        quote: list[Math.floor(random() * list.length)],
        options: options.map((item) => titleOf(item.title)),
        answer: options.indexOf(ep),
        ep: card(ep),
      });
    }
    // One guest.
    const guests = [];
    for (const ep of pool)
      for (const name of guestsOf(ep))
        if (!guests.some((other) => fold(other) === fold(name)))
          guests.push(name);
    // Only episodes whose title does not already name the guest.
    const named = (ep) => {
      const title = fold(titleOf(ep.title));
      return guestsOf(ep).some((name) =>
        fold(name)
          .split(" ")
          .some((word) => word.length >= 3 && title.indexOf(word) >= 0),
      );
    };
    const hosted = draw(
      random,
      pool.filter((ep) => guestsOf(ep).length && !named(ep)),
      1,
      () => false,
    )[0];
    if (hosted && guests.length >= 4) {
      const own = guestsOf(hosted);
      const name = own[Math.floor(random() * own.length)];
      const wrong = draw(
        random,
        guests,
        3,
        (other, out) =>
          own.some((item) => fold(item) === fold(other)) ||
          out.some((item) => fold(item) === fold(other)),
      );
      const options = shuffle([name].concat(wrong), random);
      questions.push({
        kind: "convidado",
        q: "Quem esteve na mesa como convidado neste episódio?",
        quote: titleOf(hosted.title),
        options,
        answer: options.indexOf(name),
        ep: card(hosted),
      });
    }
    // And, on alternate days, the oldest of four episodes or the series one belongs to.
    const inSeries = pool.filter(
      (ep) =>
        seriesOf(ep.title) &&
        fold(titleOf(ep.title)).indexOf(fold(seriesOf(ep.title))) < 0,
    );
    if (dayNumber(day) % 2 && inSeries.length) {
      const ep = draw(random, inSeries, 1, () => false)[0];
      const names = SERIES.map((item) => item[0]);
      const options = shuffle(
        [seriesOf(ep.title)].concat(
          draw(
            random,
            names,
            3,
            (name, out) =>
              name === seriesOf(ep.title) || out.indexOf(name) >= 0,
          ),
        ),
        random,
      );
      questions.push({
        kind: "quadro",
        q: "De qual quadro é este episódio?",
        quote: titleOf(ep.title),
        options,
        answer: options.indexOf(seriesOf(ep.title)),
        ep: card(ep),
      });
    } else {
      const four = draw(
        random,
        pool,
        4,
        (ep, out) =>
          sameTitle(ep, out) ||
          out.some((other) => other.date.slice(0, 10) === ep.date.slice(0, 10)),
      );
      const oldest = four.reduce((a, b) =>
        Date.parse(b.date) < Date.parse(a.date) ? b : a,
      );
      questions.push({
        kind: "antigo",
        q: "Qual destes episódios saiu primeiro?",
        quote: "",
        options: four.map((item) => titleOf(item.title)),
        answer: four.indexOf(oldest),
        ep: card(oldest),
      });
    }
    return { n: dayNumber(day), questions };
  },
  start(puzzle) {
    return { puzzle, picks: [] };
  },
  move(state, move) {
    const question =
      state.puzzle.questions[state.picks.length] ||
      fail("As perguntas de hoje já acabaram.");
    const pick = Number(move && move.answer);
    if (!Number.isInteger(pick) || pick < 0 || pick >= question.options.length)
      fail("Escolha uma das opções.");
    state.picks.push(pick);
    return { right: pick === question.answer, answer: question.answer };
  },
  result(state) {
    const total = state.puzzle.questions.length;
    const score = state.picks.filter(
      (pick, i) => pick === state.puzzle.questions[i].answer,
    ).length;
    const finished = state.picks.length >= total;
    return { finished, score, total, xp: finished ? score * PER_RIGHT : 0 };
  },
  view(state) {
    const questions = state.puzzle.questions;
    const current = questions[state.picks.length];
    return {
      n: state.puzzle.n,
      total: questions.length,
      perRight: PER_RIGHT,
      current: current
        ? { q: current.q, quote: current.quote, options: current.options }
        : null,
      answered: state.picks.map((pick, i) => ({
        q: questions[i].q,
        quote: questions[i].quote,
        options: questions[i].options,
        pick,
        answer: questions[i].answer,
        ep: questions[i].ep,
      })),
    };
  },
};
