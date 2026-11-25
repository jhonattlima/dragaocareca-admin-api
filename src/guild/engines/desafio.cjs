// Desafio do Mestre: a scene a day, solved with the member's own sheet. Physical approaches add the
// attribute (2 mind … 5 body), mental ones add its mirror (7 − attribute); an ability whose focus fits
// adds +2 (+3 for the especial, which charges its price). The hook rolls the d6: 6 always wins, 1 always fails.
const { ofTheDay, dayNumber, fail } = require("./common.cjs");

const XP = { critico: 12, sucesso: 10, quase: 6, falha: 4, desastre: 3 };
const BONUS = { especie: 2, classe: 2, especial: 3 };
// What a near miss costs, picked by the roll so the same play always reads the same.
const COSTS = [
  "você perdeu uma bota no caminho.",
  "seu chapéu nunca mais foi o mesmo.",
  "a taverna inteira viu.",
  "amanhã vai doer.",
  "alguém vai contar isso no próximo episódio.",
  "sobrou uma conta de hidromel no seu nome.",
];

const SCENES = [
  {
    title: "A conta pendurada",
    giver: "O taverneiro",
    text: "Alguém pendurou trinta e sete hidroméis no seu nome. O taverneiro cruza os braços e bloqueia a porta.",
    fisico: {
      label: "Sair pela janela antes que ele perceba",
      dc: 7,
      win: "Você aterrissa num monte de feno e some na noite. A conta continua pendurada, mas não em você.",
      lose: "A janela era menor do que parecia. Você fica entalado até pagar a primeira rodada.",
    },
    mental: {
      label: "Provar pelo livro-caixa que a letra não é sua",
      dc: 8,
      win: "A caligrafia é de um bardo que sumiu há anos. O taverneiro rasga a página e serve um copo de leite por conta da casa.",
      lose: "Você confunde débito com crédito e sai devendo o dobro.",
    },
  },
  {
    title: "O baú que não fecha",
    giver: "Aldabonero, o Colecionador",
    text: "O Colecionador guardou tanta coisa num baú que a tampa não fecha mais. Ele pede ajuda, desde que nada seja jogado fora. Absolutamente nada.",
    fisico: {
      label: "Sentar na tampa com todo o seu peso",
      dc: 7,
      win: "Clac! O baú fecha. Lá de dentro, alguma coisa reclama baixinho.",
      lose: "A tampa explode para cima e chovem colheres, mapas e um sapato sem par.",
    },
    mental: {
      label: "Reorganizar tudo por tamanho, cor e valor sentimental",
      dc: 8,
      win: "Sobra até espaço. O Colecionador se emociona e guarda a sua lista de organização. No baú.",
      lose: "Três horas depois você está catalogando tampinhas e o baú continua aberto.",
    },
  },
  {
    title: "A caixa de pão com dentes",
    giver: "O taverneiro",
    text: "Uma das caixas de pão da despensa tem dentes. E está olhando para você.",
    fisico: {
      label: "Agarrar a caixa e arremessá-la pela porta dos fundos",
      dc: 8,
      win: "O mímico rola ladeira abaixo e decide tentar a sorte em outra taverna.",
      lose: "A caixa morde o seu chapéu e foge com ele.",
    },
    mental: {
      label: "Oferecer um pão mais apetitoso do que você",
      dc: 7,
      win: "O mímico aceita a troca e vira o cesto de pães oficial da casa. Morde só quem não paga.",
      lose: "Ele come o pão. Depois tenta a sua mão, por via das dúvidas.",
    },
  },
  {
    title: "O troll do pedágio",
    giver: "A guarda da Cidade Mais Próxima",
    text: "Um troll cobra pedágio na única ponte até a Cidade Mais Próxima. Aceita moedas, enigmas ou elogios sinceros.",
    fisico: {
      label: "Atravessar correndo antes que ele se levante",
      dc: 8,
      win: "Quando o troll termina de bocejar, você já está do outro lado acenando.",
      lose: "Ele estica um braço enorme e você volta para o começo da ponte, de cabeça para baixo.",
    },
    mental: {
      label: "Responder ao enigma dele",
      dc: 7,
      win: '"O que tem dentes e não morde?" Um pente. O troll aplaude e ainda te empresta o dele.',
      lose: 'Você responde "um mímico". O troll fica ofendido em nome dos mímicos.',
    },
  },
  {
    title: "O chapéu do dragão",
    giver: "Tiamat, o Careca",
    text: "Um dragão careca sem chapéu pega sol na cabeça. O vento levou o chapéu para o alto do campanário.",
    fisico: {
      label: "Escalar o campanário",
      dc: 8,
      win: "Lá de cima você vê a cidade inteira. E o chapéu volta para a cabeça certa.",
      lose: "O sino toca bem na hora em que você passa por ele. A cidade inteira acorda.",
    },
    mental: {
      label: "Convencer um corvo a buscar o chapéu",
      dc: 7,
      win: "O corvo aceita em troca de um botão brilhante. Negócio fechado.",
      lose: "O corvo traz o chapéu, mas para o ninho dele. Agora é a casa dele.",
    },
  },
  {
    title: "A nota mais longa",
    giver: "Troah, o Bardo",
    text: "O bardo precisa que alguém segure a nota mais longa da balada enquanto ele afina o alaúde.",
    fisico: {
      label: "Segurar a nota até o fim do fôlego",
      dc: 7,
      win: "Os copos tremem, os cachorros uivam junto e a taverna aplaude de pé.",
      lose: "Sai um pio. O bardo finge que fazia parte do arranjo.",
    },
    mental: {
      label: "Inventar uma rima que cubra o silêncio",
      dc: 7,
      win: "A rima é tão boa que vira o refrão. Ninguém lembra da nota que faltou.",
      lose: 'Você rima "dragão" com "dragão". A plateia vaia com carinho.',
    },
  },
  {
    title: "Retrato antes do pôr do sol",
    giver: "Kavartu, o Desenhista",
    text: "O Desenhista precisa terminar o seu retrato antes do pôr do sol, e você não para de se mexer.",
    fisico: {
      label: "Ficar imóvel como uma estátua",
      dc: 7,
      win: "Nem um pombo percebe que você está vivo. O retrato fica uma obra-prima.",
      lose: "Um mosquito pousa no seu nariz. O retrato sai com três narizes.",
    },
    mental: {
      label: "Sugerir uma pose heroica que esconda o rosto",
      dc: 8,
      win: "Capa ao vento, olhar no horizonte, rosto na sombra. Pronto em dez minutos.",
      lose: "A pose é tão heroica que dá cãibra. O retrato registra a careta.",
    },
  },
  {
    title: "O javali do mercado",
    giver: "Bron, o Bárbaro",
    text: "Um javali gigante invadiu o mercado, e o Bárbaro está ocupado discutindo o preço do queijo.",
    fisico: {
      label: "Derrubar o javali no braço",
      dc: 9,
      win: "Javali no chão, feira salva. O Bárbaro nem tirou os olhos do queijo.",
      lose: "O javali te leva de carona por três barracas de frutas.",
    },
    mental: {
      label: "Atrair o javali com uma trilha de batatas",
      dc: 7,
      win: "A trilha leva o javali direto para o curral. Ele parece feliz.",
      lose: "A trilha leva o javali direto para você. Você tinha batatas nos bolsos.",
    },
  },
  {
    title: "As cores do escudo",
    giver: "Baldur, o Paladino",
    text: "O Paladino quer pintar um brasão novo no escudo e exige um bom argumento para cada cor.",
    fisico: {
      label: "Segurar o escudo pesado enquanto ele pinta",
      dc: 8,
      win: "Seus braços tremem, mas o brasão sai perfeito. Ele promete pintar o seu nome também.",
      lose: 'O escudo escorrega e o brasão ganha um borrão bem no meio. "É uma nuvem", diz você.',
    },
    mental: {
      label: "Defender o roxo com um discurso",
      dc: 8,
      win: "O discurso é tão bom que o Paladino adota o roxo e uma nova opinião formada.",
      lose: "Ele contra-argumenta com três pontos e um anexo. O escudo fica bege.",
    },
  },
  {
    title: "O chat da floresta",
    giver: "Lusa, a Druida",
    text: "Os espíritos da floresta lotaram o chat de perguntas, e a Druida precisa de reforço para responder a todos.",
    fisico: {
      label: "Correr de árvore em árvore entregando recados",
      dc: 7,
      win: "Cada espírito recebe a resposta em mãos. Um carvalho te manda um coração.",
      lose: "Você tropeça numa raiz e a raiz exige um pedido de desculpas formal.",
    },
    mental: {
      label: "Responder tudo com um único provérbio",
      dc: 8,
      win: '"Toda árvore já foi semente." Os espíritos ficam satisfeitos e um pouco emocionados.',
      lose: "O provérbio é sobre cogumelos. Os cogumelos levam para o lado pessoal.",
    },
  },
  {
    title: "Goblins no porão",
    giver: "O taverneiro",
    text: "Barulho de festa no porão. São goblins. Eles trouxeram música.",
    fisico: {
      label: "Expulsar todo mundo no grito e na vassoura",
      dc: 8,
      win: "Os goblins fogem pela janela levando só a música. O porão fica impecável.",
      lose: "Os goblins acham que a vassoura é uma dança nova e entram na coreografia.",
    },
    mental: {
      label: "Negociar: eles ficam, mas pagam a entrada",
      dc: 7,
      win: "Os goblins pagam em moedinhas e o porão vira a casa de shows mais disputada da cidade.",
      lose: "Eles pagam com moedas de chocolate. Já mordidas.",
    },
  },
  {
    title: "O mapa molhado",
    giver: "A cartógrafa da guilda",
    text: "Alguém derrubou hidromel no único mapa da masmorra. Metade dos corredores virou mancha.",
    fisico: {
      label: "Explorar no escuro com uma tocha",
      dc: 8,
      win: "Você mapeia cada corredor no peito e na coragem. O tesouro estava atrás da mancha.",
      lose: "A tocha apaga no terceiro corredor. Você volta guiado pelo cheiro de hidromel.",
    },
    mental: {
      label: "Reconstituir o mapa pela lógica",
      dc: 8,
      win: "Corredor par, armadilha ímpar. O mapa novo é melhor que o original.",
      lose: "Pela sua lógica, a masmorra tem formato de pato. Não tem.",
    },
  },
  {
    title: "O filhote na chaminé",
    giver: "A dona da hospedaria",
    text: "Um filhote de dragão fez ninho na chaminé. Acender a lareira virou um problema.",
    fisico: {
      label: "Subir no telhado e carregar o filhote",
      dc: 8,
      win: "O filhote se aninha no seu braço e solta um soluço de fumaça. Missão cumprida.",
      lose: "O filhote espirra fogo. Sua sobrancelha esquerda pede demissão.",
    },
    mental: {
      label: "Montar um ninho mais quentinho no jardim",
      dc: 7,
      win: "Pedras aquecidas, palha e uma meia velha. O filhote muda de endereço na hora.",
      lose: "O ninho fica tão bom que o filhote traz a família inteira.",
    },
  },
  {
    title: "O duelo de olhares",
    giver: "Um cavaleiro de armadura enferrujada",
    text: "Ele te desafia para um duelo de olhares. Quem piscar primeiro paga a rodada.",
    fisico: {
      label: "Não piscar de jeito nenhum",
      dc: 7,
      win: "Seus olhos lacrimejam, mas não fecham. O cavaleiro pisca, rangendo a viseira.",
      lose: "Entra um cisco. A rodada é sua. A de todo mundo.",
    },
    mental: {
      label: "Contar uma piada no momento exato",
      dc: 8,
      win: "Ele ri, pisca e ainda pede para ouvir de novo.",
      lose: "A piada é tão ruim que é você quem fecha os olhos de vergonha.",
    },
  },
  {
    title: "A porta que fala",
    giver: "Uma porta muito antiga",
    text: 'A porta da masmorra só abre com a senha. Ela dá uma dica: "é a palavra que você não deve dizer".',
    fisico: {
      label: "Arrombar a porta",
      dc: 9,
      win: 'A porta cede com um suspiro dramático. "Ninguém mais respeita um enigma", resmunga.',
      lose: "A porta é mais dura que você. E mais orgulhosa também.",
    },
    mental: {
      label: "Ficar em silêncio absoluto",
      dc: 7,
      win: "Você não diz nada. A porta range e abre. A senha era o silêncio.",
      lose: 'Você aguenta quatro segundos e solta um "e aí?". A porta continua fechada.',
    },
  },
  {
    title: "O gato que flutua",
    giver: "A bruxa do fim da rua",
    text: "O gato da bruxa caiu no caldeirão e agora flutua. Ela quer o gato de volta no chão até o jantar.",
    fisico: {
      label: "Pular e agarrar o gato no ar",
      dc: 8,
      win: "Você agarra o gato no salto. Ele finge que planejou tudo.",
      lose: "Você agarra o gato e passa a flutuar junto com ele.",
    },
    mental: {
      label: "Descobrir o contrafeitiço na receita",
      dc: 8,
      win: "Era só uma pitada de sal grosso. O gato pousa com a dignidade de sempre.",
      lose: "Você usa açúcar. Agora o gato flutua e brilha.",
    },
  },
  {
    title: "A roda solta",
    giver: "O ferreiro",
    text: "A roda da carroça soltou bem no meio da descida para a feira medieval.",
    fisico: {
      label: "Segurar a carroça no braço",
      dc: 9,
      win: "Você para a carroça a dois palmos da barraca de vasos. A feira aplaude.",
      lose: "A carroça para, mas só depois da barraca de vasos.",
    },
    mental: {
      label: "Usar as abóboras como contrapeso",
      dc: 7,
      win: "Abóboras para trás, carroça equilibrada. A feira ganha até um espetáculo.",
      lose: "As abóboras descem a ladeira na frente. Ninguém nunca viu nada igual.",
    },
  },
  {
    title: "O fantasma do banheiro",
    giver: "O taverneiro",
    text: "Toda noite um fantasma tranca a porta do banheiro da taverna por dentro.",
    fisico: {
      label: "Arrombar a porta",
      dc: 8,
      win: "A porta abre e o fantasma, envergonhado, promete bater antes de entrar.",
      lose: "A porta abre para dentro. Você entra junto com ela.",
    },
    mental: {
      label: "Perguntar o que ele quer",
      dc: 7,
      win: "Ele só queria companhia para jogar cartas. Agora tem mesa cativa toda quinta.",
      lose: "Ele quer conversar. Sobre o tempo. Por três horas.",
    },
  },
  {
    title: "O último pão de queijo",
    giver: "A mesa da party",
    text: "Resta um único pão de queijo na mesa e quatro aventureiros de olho nele.",
    fisico: {
      label: "Ser o mais rápido",
      dc: 8,
      win: "Sua mão chega primeiro. O pão de queijo ainda estava quentinho.",
      lose: "Quatro mãos chegam juntas. O pão de queijo vira farelo.",
    },
    mental: {
      label: 'Gritar "olha um dragão!" e aproveitar a distração',
      dc: 7,
      win: "Todos olham para a janela. Quando voltam, só sobrou o guardanapo.",
      lose: "Tinha mesmo um dragão na janela. Ele levou o pão de queijo.",
    },
  },
  {
    title: "O spoiler do Filmão",
    giver: "A sala do Filmão Careca",
    text: "Um viajante ameaça contar o final do filme antes da sessão do Filmão.",
    fisico: {
      label: "Tapar a boca dele com um pão",
      dc: 7,
      win: "O pão entra no momento exato. A sessão está salva.",
      lose: "Ele engole o pão inteiro e conta o final de boca cheia.",
    },
    mental: {
      label: "Contar um spoiler falso mais convincente",
      dc: 8,
      win: "Seu final inventado é tão bom que ele duvida do verdadeiro e fica quieto.",
      lose: "Seu spoiler falso é o final verdadeiro. Ops.",
    },
  },
  {
    title: "A árvore da esquete",
    giver: "A trupe da taverna",
    text: "Falta um ator para a esquete de hoje à noite, e o papel é… uma árvore.",
    fisico: {
      label: "Ficar duas horas de braços abertos",
      dc: 8,
      win: "Um passarinho pousa no seu braço no meio da cena. Aplausos de pé.",
      lose: "No segundo ato, a árvore boceja. No terceiro, senta.",
    },
    mental: {
      label: "Improvisar a árvore mais dramática do reino",
      dc: 7,
      win: "Sua árvore perde as folhas no outono com tanta emoção que a plateia chora.",
      lose: "Você improvisa tanto que a árvore vira a protagonista. A trupe não gostou.",
    },
  },
];

const powerOf = (attribute, approach) =>
  approach === "fisico" ? attribute : 7 - attribute;
const sheetOf = (profile) => {
  const attribute = Number(profile.attribute);
  return {
    attribute: attribute >= 2 && attribute <= 5 ? attribute : 3,
    abilities: profile.abilities || [],
  };
};
const fits = (ability, approach) =>
  !ability.focus || ability.focus === approach;

module.exports = {
  key: "desafio",
  xp: XP.critico,
  puzzle(day) {
    return Object.assign(
      { n: dayNumber(day) },
      ofTheDay(SCENES, "desafio", day),
    );
  },
  start(puzzle) {
    return { puzzle, roll: null };
  },
  move(state, move, ctx) {
    if (state.roll) fail("O Mestre já rolou o dado de hoje.");
    const approach =
      move && (move.approach === "fisico" || move.approach === "mental")
        ? move.approach
        : fail("Escolha como encarar a cena.");
    const sheet = sheetOf(ctx.profile);
    let ability = null;
    if (move.ability) {
      ability =
        sheet.abilities.find((item) => item.kind === move.ability) ||
        fail("Essa habilidade não está na sua ficha.");
      if (!fits(ability, approach))
        fail(`${ability.name} não combina com esse caminho.`);
    }
    const die = 1 + Math.floor(Math.random() * 6);
    const power = powerOf(sheet.attribute, approach);
    const bonus = ability ? BONUS[ability.kind] : 0;
    const total = die + power + bonus;
    const dc = state.puzzle[approach].dc;
    const outcome =
      die === 6
        ? "critico"
        : die === 1
          ? "desastre"
          : total >= dc
            ? "sucesso"
            : total >= dc - 2
              ? "quase"
              : "falha";
    state.roll = {
      approach,
      ability: ability
        ? { kind: ability.kind, name: ability.name, limit: ability.limit }
        : null,
      die,
      power,
      bonus,
      total,
      dc,
      outcome,
    };
    return state.roll;
  },
  result(state) {
    if (!state.roll) return { finished: false, score: 0, total: 6, xp: 0 };
    return {
      finished: true,
      score: state.roll.die,
      total: 6,
      xp: XP[state.roll.outcome],
    };
  },
  view(state, ctx) {
    const scene = state.puzzle;
    const sheet = sheetOf(ctx.profile);
    const approach = (name) => ({
      label: scene[name].label,
      dc: scene[name].dc,
      power: powerOf(sheet.attribute, name),
    });
    const roll = state.roll;
    const won =
      roll &&
      (roll.outcome === "critico" ||
        roll.outcome === "sucesso" ||
        roll.outcome === "quase");
    return {
      n: scene.n,
      title: scene.title,
      giver: scene.giver,
      text: scene.text,
      fisico: approach("fisico"),
      mental: approach("mental"),
      attribute: sheet.attribute,
      abilities: sheet.abilities.map((item) => ({
        kind: item.kind,
        name: item.name,
        focus: item.focus,
        bonus: BONUS[item.kind],
        limit: item.limit,
      })),
      roll: roll
        ? Object.assign({}, roll, {
            story: won ? scene[roll.approach].win : scene[roll.approach].lose,
            cost:
              roll.outcome === "quase"
                ? COSTS[(roll.total + roll.dc) % COSTS.length]
                : "",
            xp: XP[roll.outcome],
          })
        : null,
    };
  },
};
