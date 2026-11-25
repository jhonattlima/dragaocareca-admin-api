// Palavra do Dragão: a word of the guild's world a day, six tries. The number of tiles is the first clue;
// after the third miss Tiamat drops a hint. Any letters of the right length count as a try.
const { ofTheDay, dayNumber, fold, fail } = require("./common.cjs");

const MAX = 6;
const XP = [15, 13, 11, 9, 7, 5]; // by the try that found it; a lost day still pays 2.
const WORDS = [
  ["TROAH", "O bardo que só atrasou 37 anos."],
  ["BRON", "Resolve primeiro, pergunta depois."],
  ["LUSA", "Fala com a natureza e com o chat."],
  ["TIAMAT", "O dragão que dá nome à guilda."],
  ["BALDUR", "Escudo erguido e opinião formada."],
  ["KAVARTU", "Se não tem ilustração, não aconteceu."],
  ["CARECA", "O dragão não tem um fio sequer."],
  ["DRAGÃO", "Cospe fogo e dá nome ao podcast."],
  ["GUILDA", "Você está dentro dela agora."],
  ["TAVERNA", "Hidromel, causos e conta pendurada."],
  ["HIDROMEL", "Deu nome à primeira trilogia de RPG."],
  ["BARDO", "Toca, canta e conta a história do jeito dele."],
  ["DRUIDA", "Conversa com as árvores e elas respondem."],
  ["PALADINO", "Jurou proteger os fracos. E dar opinião."],
  ["BÁRBARO", "Fúria primeiro, plano nunca."],
  ["MAGIA", "Faísca na ponta dos dedos."],
  ["POÇÃO", "Vermelha cura. Verde… melhor nem perguntar."],
  ["DADOS", "Rolam e decidem o destino da mesa."],
  ["MESTRE", "Narra, julga e às vezes ri da sua desgraça."],
  ["FICHA", "Onde mora o seu personagem."],
  ["QUEST", "O que está pregado no quadro da taverna."],
  ["ORÁCULO", "Vê o futuro e só fala por enigmas."],
  ["BARÃO", "Nobre de título e cheio de segredos."],
  ["LUAR", "Malicioso, no primeiro capítulo do Silêncio."],
  ["OESTE", "Para onde os Sete Inúteis foram parar."],
  ["FESTA", "Em Se Perder Não Vale, a de aniversário é lendária."],
  ["ESCUDO", "Ergue, apara e ainda serve de bandeja."],
  ["ESPADA", "Tem fio, tem bainha e às vezes tem nome."],
  ["ALAÚDE", "O instrumento de corda de todo bardo."],
  ["TRILHA", "Toda história fica melhor com uma."],
  ["GOBLIN", "Pequeno, verde e sempre tramando algo."],
  ["ELFO", "Orelhas pontudas e paciência de séculos."],
  ["ANÃO", "Barba longa, machado curto."],
  ["TOCHA", "Ninguém entra na masmorra sem uma."],
  ["MAPA", "Mostra o caminho, até alguém derrubar bebida nele."],
  ["TESOURO", "O que espera no fim da masmorra."],
  ["MASMORRA", "Corredores, armadilhas e um baú no fim."],
  ["MOEDA", "Paga a conta. Às vezes."],
  ["FLECHA", "Sai do arco e raramente volta."],
  ["LADINO", "Abre fechaduras e bolsos alheios."],
  ["GRIFO", "Metade águia, metade leão."],
  ["FEITIÇO", "Palavras, gestos e um pouco de sorte."],
];

// 2: right letter in the right place · 1: in the word, elsewhere · 0: not there (repeats are counted).
function marks(guess, key) {
  const result = new Array(key.length).fill(0);
  const left = {};
  for (let i = 0; i < key.length; i++) {
    if (guess[i] === key[i]) result[i] = 2;
    else left[key[i]] = (left[key[i]] || 0) + 1;
  }
  for (let i = 0; i < key.length; i++) {
    if (result[i] === 0 && left[guess[i]]) {
      result[i] = 1;
      left[guess[i]]--;
    }
  }
  return result;
}

module.exports = {
  key: "palavra",
  xp: XP[0],
  puzzle(day) {
    const [word, hint] = ofTheDay(WORDS, "palavra", day);
    return { n: dayNumber(day), word, hint };
  },
  start(puzzle) {
    return { puzzle, guesses: [] };
  },
  move(state, move) {
    const guess = fold(move && move.guess).replace(/[^A-Z]/g, "");
    const key = fold(state.puzzle.word);
    if (
      state.guesses.length >= MAX ||
      state.guesses.some((item) => item.marks.every((mark) => mark === 2))
    )
      fail("A palavra de hoje já foi decidida.");
    if (guess.length !== key.length)
      fail(`A palavra de hoje tem ${key.length} letras.`);
    if (state.guesses.some((item) => item.word === guess))
      fail("Você já tentou essa.");
    const entry = { word: guess, marks: marks(guess, key) };
    state.guesses.push(entry);
    return entry;
  },
  result(state) {
    const won = state.guesses.findIndex((item) =>
      item.marks.every((mark) => mark === 2),
    );
    const finished = won >= 0 || state.guesses.length >= MAX;
    return {
      finished,
      score: won >= 0 ? MAX - won : 0,
      total: MAX,
      xp: !finished ? 0 : won >= 0 ? XP[won] : 2,
    };
  },
  view(state) {
    const result = module.exports.result(state);
    return {
      n: state.puzzle.n,
      length: fold(state.puzzle.word).length,
      max: MAX,
      guesses: state.guesses,
      hint:
        result.finished || state.guesses.length >= 3 ? state.puzzle.hint : "",
      word: result.finished ? state.puzzle.word : "",
      won: result.score > 0,
    };
  },
};
