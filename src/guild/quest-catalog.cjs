// The quest board, shared by PocketBase's JSVM (which grades and pays XP) and the Astro pages (which show it).
// Quiz answers live only here: pages render questions through publicQuest(), and grading happens in the hook.
//
// kind 'task': done elsewhere in the Guild; the hook checks the condition before paying.
// kind 'quiz': one scored attempt; XP is proportional to the right answers.
// kind 'game': a daily game (lib/games.js plays and pays it); xp is the most a day can pay.
// status 'soon': on the board as a teaser, not playable yet.
const QUESTS = [
  {
    key: "sangue",
    kind: "photo",
    xp: 75,
    tag: "Missão",
    giver: "A Guilda",
    title: "Doar sangue",
    blurb:
      "(pode substituir por outro ato de caridade). Registre com uma foto.",
    goal: "Uma recompensa a cada três meses.",
    href: "/quests/sangue",
    action: "Registrar doação",
  },
  {
    key: "filmao",
    kind: "film",
    xp: 10,
    tag: "Filmão Careca",
    giver: "A Guilda",
    title: "Avaliar o Filmão",
    blurb: "Dê sua nota aos filmes que assistiu.",
    goal: "10 XP por filme, uma única vez. Avaliações anteriores também contam.",
    href: "/quests/filmao",
    action: "Escolher filme",
  },
  {
    key: "fruta",
    kind: "photo",
    daily: true,
    xp: 5,
    tag: "Missão diária",
    giver: "Tiamat, o Careca",
    title: "Uma fruta por dia",
    blurb:
      "Coma uma fruta, registre uma foto e ganhe 5 XP. Um pequeno cuidado também faz parte da aventura.",
    goal: "Envie uma foto da sua fruta. Vale uma vez por dia, no horário de Brasília.",
    href: "/quests/fruta",
    action: "Registrar minha fruta",
  },
  {
    key: "ficha",
    kind: "task",
    status: "soon",
    task: "sheet",
    xp: 30,
    tag: "Tarefa",
    giver: "O taverneiro",
    title: "Monte sua ficha",
    blurb:
      "Toda aventura começa com um nome. Dê ao seu personagem espécie, classe e um nome para a taverna chamar.",
    goal: "Preencha nome do personagem, espécie e classe na sua ficha.",
    href: "/ficha/editar",
    action: "Abrir a ficha",
  },
  {
    key: "top5",
    kind: "task",
    status: "soon",
    task: "top5",
    xp: 50,
    tag: "Tarefa",
    giver: "Aldabonero, o Colecionador",
    title: "Seu Top 5 de jogos",
    blurb:
      "O Colecionador quer guardar a lista dos cinco jogos da sua vida. Absolutamente todos, nem um a mais.",
    goal: "Publique sua lista no mural do Top 5.",
    href: "/top5",
    action: "Preencher meu Top 5",
  },
  {
    key: "quem-e-quem",
    kind: "quiz",
    status: "soon",
    xp: 30,
    tag: "Quiz",
    giver: "Tiamat, o Careca",
    title: "Quem é quem na party",
    blurb:
      "Seis perguntas sobre os aventureiros do Dragão Careca. Quem dá voz a quem, quem guarda tudo e quem fala com o chat.",
    questions: [
      {
        q: "Quem dá voz ao Bron, o Bárbaro?",
        options: [
          "Diego Broniszak",
          "Eric Farias",
          "Jader Brasil",
          "Vicente Raiol",
        ],
        answer: 1,
      },
      {
        q: "Qual é o título do Troah?",
        options: ["O Paladino", "O Colecionador", "O Bardo", "O Desenhista"],
        answer: 2,
      },
      {
        q: "Quem é o dragão que dá nome à guilda?",
        options: ["Tiamat", "Baldur", "Kavartu", "Aldabonero"],
        answer: 0,
      },
      {
        q: "Quem guarda tudo. Absolutamente tudo?",
        options: ["Lusa", "Bron", "Troah", "Aldabonero"],
        answer: 3,
      },
      {
        q: "Lusa, a Druida, fala com a natureza e com…",
        options: ["os dragões", "o chat", "o taverneiro", "os mortos"],
        answer: 1,
      },
      {
        q: "Quem interpreta Baldur, o Paladino?",
        options: [
          "Eduardo Montenegro",
          "Jhonatt Lima",
          "Jader Brasil",
          "Eric Farias",
        ],
        answer: 2,
      },
    ],
  },
  {
    key: "campanhas",
    kind: "quiz",
    status: "soon",
    xp: 25,
    tag: "Quiz",
    giver: "Kavartu, o Desenhista",
    title: "Crônicas das campanhas",
    blurb:
      "Você ouviu os Especiais de RPG com fone, como manda o figurino? Cinco perguntas sobre as campanhas da guilda.",
    questions: [
      {
        q: "Qual foi a primeira trilogia de RPG da guilda?",
        options: [
          "Sete Inúteis e um Sumiço",
          "A Sociedade do Hidromel",
          "O Silêncio dos Indecentes",
          "Se Perder Não Vale",
        ],
        answer: 1,
      },
      {
        q: "Em Sete Inúteis e um Sumiço, Troah só atrasou…",
        options: ["7 anos", "3 dias", "37 anos", "100 anos"],
        answer: 2,
      },
      {
        q: "Qual capítulo abre O Silêncio dos Indecentes?",
        options: [
          "Um luar malicioso",
          "Jogos morais",
          "Agora é um pesadelo",
          "Dança com bobos",
        ],
        answer: 0,
      },
      {
        q: "Em que cenário se passa Sete Inúteis e um Sumiço?",
        options: [
          "Ficção científica",
          "Terror cósmico",
          "Pirataria",
          "Faroeste",
        ],
        answer: 3,
      },
      {
        q: "Se Perder Não Vale gira em torno de uma lendária…",
        options: [
          "coroação",
          "festa de aniversário",
          "batalha naval",
          "feira medieval",
        ],
        answer: 1,
      },
    ],
  },
  {
    key: "palavra",
    kind: "game",
    xp: 15,
    tag: "Jogo diário",
    giver: "Tiamat, o Careca",
    title: "Palavra do Dragão",
    blurb:
      "Uma palavra do mundo da guilda por dia e seis tentativas para descobrir. Errou três? O dragão solta uma dica.",
    href: "/jogos/palavra",
    action: "Adivinhar a palavra",
  },
  {
    key: "desafio",
    kind: "game",
    xp: 12,
    tag: "Jogo diário",
    giver: "O Mestre",
    title: "Desafio do Mestre",
    blurb:
      "Uma cena nova a cada dia. Escolha entre força e cabeça, chame uma habilidade da sua ficha e role o d6.",
    href: "/jogos/desafio",
    action: "Encarar a cena",
  },
  {
    key: "trivia",
    kind: "game",
    status: "soon",
    xp: 15,
    tag: "Jogo diário",
    giver: "Kavartu, o Desenhista",
    title: "Trívia do Episódio",
    blurb:
      "Cinco perguntas tiradas dos episódios: destaques, convidados e quadros. Quem ouve com fone leva vantagem.",
    href: "/jogos/trivia",
    action: "Responder a trívia",
  },
  {
    key: "quem-disse",
    kind: "game",
    status: "soon",
    xp: 10,
    tag: "Jogo diário",
    giver: "Troah, o Bardo",
    title: "Quem disse?",
    blurb:
      "Uma fala, sete aventureiros. Aponte quem disse cada uma antes que o bardo termine a música.",
    href: "/jogos/quem-disse",
    action: "Descobrir quem disse",
  },
  {
    key: "musica-troah",
    kind: "quiz",
    status: "soon",
    xp: 40,
    tag: "Quiz musical",
    giver: "Troah, o Bardo",
    title: "Que episódio é essa música?",
    blurb:
      "O Bardo toca um trecho da trilha e você diz de qual episódio ela é. Fones a postos.",
    questions: [],
  },
  {
    key: "formas-bron",
    kind: "quiz",
    status: "soon",
    xp: 30,
    tag: "Quiz",
    giver: "Bron, o Bárbaro",
    title: "As formas do Bron",
    blurb:
      "Bron já foi muita coisa ao longo das aventuras. Você lembra de todas as formas do Bárbaro?",
    questions: [],
  },
];

function findQuest(key) {
  for (const quest of QUESTS) if (quest.key === key) return quest;
  return null;
}
const playable = (quest) => !!quest && quest.status !== "soon";

// Everything a page may show: answers are left out until the member has played.
function publicQuest(quest) {
  const copy = {};
  for (const name in quest) if (name !== "questions") copy[name] = quest[name];
  copy.questions = (quest.questions || []).map((item) => ({
    q: item.q,
    options: item.options.slice(),
    audio: item.audio || "",
  }));
  return copy;
}
function answerKey(quest) {
  return (quest.questions || []).map((item) => item.answer);
}

// answers: one option index per question (anything else counts as blank). XP rounds to the nearest point.
function gradeQuiz(quest, answers) {
  const questions = quest.questions || [];
  const list = Array.isArray(answers) ? answers : [];
  const picks = questions.map((item, i) => {
    const value = Number(list[i]);
    return Number.isInteger(value) && value >= 0 && value < item.options.length
      ? value
      : -1;
  });
  const score = picks.reduce(
    (sum, pick, i) => sum + (pick === questions[i].answer ? 1 : 0),
    0,
  );
  const total = questions.length;
  return {
    score,
    total,
    picks,
    xp: total ? Math.round((quest.xp * score) / total) : 0,
  };
}

module.exports = {
  QUESTS,
  findQuest,
  playable,
  publicQuest,
  answerKey,
  gradeQuiz,
};
