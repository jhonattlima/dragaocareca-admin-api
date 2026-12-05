# Arquitetura conferida · 05/12/2026

Esta referência registra a revisão do PR de runtime. Atualizar as evidências ao
trabalhar novamente; os SHAs abaixo são observações, nunca refs fixas de deploy.
Planejamento entre repositórios permanece no ecosystem. Dados e regras do podcast
pertencem à admin-api; consumidores não devem recriar feed, datas ou mídia.

## Fontes e limites da conferência

Foram buscadas as branches padrão e lidos AGENTS/contextos, contratos e código de
API, site-v2, admin-ui, deploy e ecosystem. Bases: API `386e92d`, site `3d003cb`,
admin-ui `4533361`, deploy `bdb0142`, ecosystem `b5c5abb`. Admin-ui foi consultado
como consumidor; não foi alterado. O repositório do bot não está acessível nesta
conexão: seu contrato foi conferido no produtor, schemas e documentação, sem
afirmar revisão do código do bot.

GETs públicos foram conferidos diretamente, sem login, mutações ou chamadas a
providers de publicação. O indexador web retornou uma cópia Angular antiga da
home; o GET atual retornou a home SSR da V2. Cache de busca não é prova de deploy.

## O que respondeu ao vivo

| Superfície | Observação |
| --- | --- |
| `https://dragaocareca.com/` e `www` | 200, home SSR `Dragão Careca · Podcast` |
| `https://api.dragaocareca.com/v1/public/episodes` | 200, 372 episódios; mais recente ID 372, DC 356, publicado 04/12/2026 |
| `/v1/public/site-config`, `/about`, `/contact`, `/social`, `/supporters` | DTOs públicos atuais, da API própria |
| mídia do episódio recente | URLs canônicas `https://api.dragaocareca.com/media/episodes/372/...` |
| `https://feed.dragaocareca.com/` | 200, RSS XML servido pela API |
| `/guilda` e `/taverna` anônimos | redirecionam ao login da Guilda no mesmo host |
| site `/api/health` | 200, corpo `ok`, sem metadata de release nesta observação |
| API `/health` | 200, lifecycle de candidatos ready; sem metadata de release |
| API `/ready` | 404 na versão implantada observada; é adição deste PR |

Não foi possível determinar o SHA exato implantado apenas por essas respostas.
O merge do PR V2 #2 foi confirmado no GitHub, mas ausência dos headers novos no
site significa que não se deve tratar esse merge como comprovação de rollout.
Nenhuma inspeção SSH ou mudança da VPS foi executada.

## Caminhos de dados e responsabilidades

| Componente | Dados/contrato | Fonte de implementação |
| --- | --- | --- |
| site público Astro, pasta `site/` da V2 | `/v1/public/*`; identidade `episodeId` distinta do número editorial; nullable media, créditos e links originais | V2 `compartilhado/public-api.ts`, `episodes.ts`, `site/src/lib/public-site.ts` |
| API própria Express/Node/SQLite | catálogo, pubDate, feed/GUID, arquivos, publicação, IA, autenticação e regras | `src/routes/public-*.ts`, `feed.routes.ts`, `src/services/`, `src/database/` |
| admin Angular independente | Google → JWT de admin; upload privado → YouTube → Save; nunca provider keys no browser | admin-ui `src/app/core/api.service.ts`, `pages/manage/manage.component.ts` |
| Guilda na raiz da V2 | `/v1/guild`, identidade/sessão própria, perfis, ranking, jogos, missões, feitos, wiki e uploads | adaptadores `src/guild/`, `compartilhado/guild-api.ts`; API `src/guild/` e rotas Guild |
| Taverna Colyseus independente | tickets emitidos pelo site, protocolo compartilhado e estado JSON persistente; writer único | V2 `taverna/shared/`, `taverna/src/`, ticket do portal |
| bot Telegram | API envia contrato privado, bot faz entrega; long polling externo continua opt-in na API | schemas/promotion/launch da API; código do bot não acessível |
| Caddy/Compose | edge e serviços privados; host do feed separado; database/media/public/generated persistentes | deploy; configuração versionada ainda incompleta frente à VPS, conforme handoff |

O frontend antigo e o PocketBase não são a origem atual dos episódios/Guilda.
Referências históricas não autorizam restaurar SDK, dados, páginas ou fluxos antigos.
Não alterar origem da API, nomes/URLs de mídia, RSS, GUIDs ou registros de episódios
para implementar infraestrutura. Episódios novos continuam no mesmo banco servidor.

## Contratos recentes que não podem regredir

1. Candidato aprovado apenas promove mídia privada e retorna a revisão do arquivo.
   Não cria intenção de publicação ou entrega Telegram/Meta. A interface atual
   confirma: salvar o episódio cria a promoção final; posts sociais aguardam a
   publicação. Consultar status de substituição antes de Save pode retornar 404.
   Fontes: `trailer-candidate-approval.service.ts`, `episode-promotion-save.service.ts`,
   admin-ui `startYoutubeTrailerJob`, verifier `trailer-candidate-release`.
2. Revisão de promoção Telegram é digest de mídia + título + número + URLs. Editar
   metadados sem mudar o MP4 gera nova revisão. Ler a revisão persistida mais recente,
   vinculada ao episódio e SHA/bytes da mídia; ACK antigo não confirma payload novo.
3. Áudio recebe ID3/capa JPEG no Save, preservando pacotes de áudio/checkpoints;
   GUID e visibilidade pública continuam sob a API. Não reverter esses serviços.
4. Transcrição é Groq com checkpoints/retry; resumo Gemini com fallback Groq;
   hashtags são independentes. O worker deve recuperar também staging de rascunhos,
   que `episodeRepository.listAll()` exclui intencionalmente.
5. Auth de administrador do podcast e sessão/roles da Guilda são limites distintos.
   Um admin da Guilda não ganha autenticação de operador do podcast.

## Compatibilidade deste PR de runtime

O Compose atual inicia `node dist/server.js` em um único serviço API. Remover os
workers desse comando quebraria as tarefas de fundo ao atualizar apenas a imagem.
Por isso o default continua `combined` (HTTP + workers), com drain supervisionado.

- Atualização normal do serviço existente: `server.js`, sem RUNTIME_ROLE, mantém
  ambos no processo. Não adicionar outro worker junto desse processo.
- Separação explícita futura: `http.js` (ou `server.js` com RUNTIME_ROLE=http) e
  `worker.js` com RUNTIME_ROLE=worker. Comandos/papéis incompatíveis falham.
- Slots HTTP nunca podem usar default combined. Deploy deve selecionar papéis,
  garantir somente um worker e manter banco/arquivos compartilhados, sem copiar DB.
- Encerramento espera trabalho em andamento; timeout é falha, não sucesso fictício.
- Filas de IA são persistidas; polling gerenciado pode acrescentar até 30s ao início.

## Método para próximas mudanças

1. Fetch das branches padrão; registrar bases e estado dos PRs, sem reset de dados.
2. Ler contexto atual e consumidores reais, não apenas planos ou testes antigos.
3. Conferir rotas/DTOs/origens e comportamento público com GETs; separar fato
   observado de inferência. SHA exato exige evidência que o runtime forneça.
4. Montar matriz de compatibilidade com o comando e configuração já implantados.
5. Usar fixtures sintéticos para mutações; provar casos positivos e negativos,
   retomada de jobs, sessão e ausência de entregas reais.
6. Rodar CI completo e smoke de imagens sobre o head final. Corrigir divergência de
   teste só quando o contrato atual e sua evidência explicarem a diferença.
7. Entregar commits e PR revisável; merge/deploy são etapas separadas. Não declarar
   CI verde, versão implantada ou revisão de componente sem confirmação.
