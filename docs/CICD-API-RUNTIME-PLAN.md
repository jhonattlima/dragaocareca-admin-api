# PR 2 · API HTTP, worker singleton e CI

Status: revisão de compatibilidade na branch `codex/cicd-api-runtime`; validar o head final no PR.
Referência obrigatória: ARCHITECTURE-BASELINE-20261205.md (código, consumidores e GETs atuais).
Base: `main` 386e92d67a24d33e83976dfd6ee6ae50ec1ca3ff, conferida em 05/12/2026.
Contrato: IMPLEMENTATION-HANDOFF.md enviado pelo proprietário. Contexto central e
repositório deploy acessíveis e lidos. A reconciliação com a VPS continua sendo
um pré-requisito de ativação, separado deste PR de aplicação.

## Problema e resultado

O antigo `server.ts` iniciava workers mesmo com DISABLE_BACKGROUND_WORKERS=true,
por exceções internas e flags ENABLE_*. Dois slots duplicariam processamento.
A separação explícita usa `node dist/http.js` e `node dist/worker.js`, na mesma
imagem. O default `server.js` mantém HTTP + workers do Compose existente; com
RUNTIME_ROLE=http ele também pode ser um slot estritamente HTTP. O papel deve
coincidir com o command; divergência encerra o processo. Nenhuma flag ENABLE_*
transforma o processo HTTP em worker.

Arquivos centrais: `src/runtime/`, `server.ts`, `http.ts`, `worker.ts`, `worker-bootstrap.ts`,
starters em `src/workers/` e serviços de transcrição, resumo, Telegram e mosaico.
Os requests persistem transcrição/resumo e pedidos de mosaico; o consumidor
separado recupera esses estados, inclusive após reinício. Filas, contratos de
publicação e lógica de feed existentes são preservados.

## Contrato de operação

- Compatibilidade: server.js sem RUNTIME_ROLE continua combined, como o serviço único atual.
  Não iniciar outro worker junto desse processo.
- HTTP separado: http.js, ou server.js com RUNTIME_ROLE=http; DISABLE_BACKGROUND_WORKERS=true.
- Singleton separado: RUNTIME_ROLE=worker, command `node dist/worker.js`. Usar o MESMO
  SQLite e todos os mesmos diretórios persistentes de mídia, staging, generated,
  candidatos e backups do HTTP. Nunca copiar o banco por slot.
- As flags antigas ainda selecionam integrações no worker; não passar todas como
  true indiscriminadamente. Telegram long polling continua opt-in; dona-sonja
  permanece seu proprietário por padrão.
- Inicialização de manutenção, journals, candidatos, cleanup e mosaico pertence
  apenas ao singleton. O deploy deve garantir stop-before-start e exatamente UM
  worker. Este PR não instala um coordenador de múltiplos workers nem ativa slots.
- SIGTERM/SIGINT mudam prontidão para draining, param timers/aquisições antes de
  aguardar o job/lease ativo. Laços de lote não pegam o próximo item. O resolver
  Spotify não se rearma no finally, nem por wake após stop. Telegram encerra a
  espera de retry e termina o update em processamento.
- SHUTDOWN_TIMEOUT_MS: padrão 90000; faixa 100..300000. O Compose precisa de
  stop_grace_period MAIOR que esse limite. Timeout sai com código 1 e deixa o
  trabalho durável para a recuperação existente; não anuncia shutdown limpo.
- `/ready` executa apenas SELECT 1 local e confirma fase ready, com no-store.
  Metadata allowlisted: SHA completo ou unknown, role, startedAt, slot, phase,
  contagem local de workers. Não consulta providers. `/health` mantém campos
  legados; candidato no HTTP é external, nunca uma alegação sobre outro processo.
- Worker não abre HTTP. HEALTHCHECK lê heartbeat privado atualizado a cada 10s,
  valida PID, fase, SHA e idade <30s. API_WORKER_HEALTH_FILE pode substituir
  `/tmp/dragaocareca-worker-health.json` com um caminho gravável no container.
- Os entrypoints oficiais sempre definem o papel antes de carregar os serviços.
  Apenas o papel http proíbe estritamente background; combined preserva o serviço legado.
  Uso standalone por verificadores conserva seams inline com providers falsos.

## CI e evidências

Workflow `API da Guilda`: pull_request para main e acionamento manual. Não publica
imagem, não acessa VPS e não dispara deploy. npm ci, typecheck, build único e
cinco grupos explícitos em `scripts/verify-ci.cjs`, que executa dist sem recompilar.
Cada verifier recebe banco/mídia próprios ou cria seu fixture isolado, sem arquivos env/credenciais de
runtime, e um bloqueio de transporte externo. `npm test` é placeholder e não é usado.

Os testes novos comprovam:
- HTTP com todos os ENABLE_* e Guild/candidatos ativados ainda possui zero workers;
- worker inicia com a porta pública já ocupada por outro listener;
- shutdown durante primeiro job espera a lease e não readquire/rearma timer;
- HTTP persiste fila sem chamar provider; outro processo consome resumo e hashtags do rascunho;
- server.js sem configuração nova mantém HTTP e workers do deploy existente;
- SIGTERM real em Linux, incluindo prontidão worker draining;
- roles incompatíveis falham; release SHA é preservado.

No Windows, runtime (3 verificadores), typecheck/build e os 12 verificadores Guild
passaram. Verificadores antigos que dependem de symlink POSIX ou removem SQLite
aberto não são adaptados/afrouxados: a suíte Linux no PR é a evidência final.

O target Docker api é construído sem push, executa HTTP e worker sem rede externa,
com dados efêmeros e sem portas publicadas, confere SHA/role e saída 0 ao parar.
Caption-aligner permanece independente: seu target só entra no CI se os arquivos
próprios mudarem ou mediante opção manual verify_aligner. Se alterar a seção do
aligner no Dockerfile compartilhado, acionar essa opção na revisão.

## Compatibilidade, migrações e rollback

O serviço atual continua compatível: o command padrão mantém HTTP + workers.
Ativar blue/green ainda depende do Compose reconciliado e de papéis explícitos:
NUNCA iniciar dois processos combined, nem um combined e um worker separado.
Para a separação, validar HTTP sem workers, parar o combined antigo antes de
iniciar o singleton, confirmar exatamente um worker e preservar os volumes.
Revisão, ensaio e autorização do operador permanecem etapas separadas.

Não há migração de schema nova neste PR. As migrações existentes no getDb são
aditivas e continuam no contrato atual; ensaiar em cópia e tirar backup antes de
releases que alterem schema. Nunca executar SQLITE_RESET=true em produção.
Rollback reverte upstream e imagem/command do worker juntos. Para versão anterior
que embute workers no HTTP, PARAR o singleton antes de iniciar o HTTP antigo.
Não restaurar SQLite automaticamente e não apagar mídia/filas.

## Aceite

- [x] Main atual, AGENTS e contexto central/deploy consultados.
- [x] HTTP e worker extraídos; filas HTTP persistidas; drain implementado.
- [x] Runtime e verificadores Guild locais aprovados.
- [ ] Suíte completa Linux e Docker aprovados no PR.
- [ ] Revisão por Jhonat; ativação depende do PR de deploy/reconciliação.
- [ ] Ensaio real de rollout/rollback e aprovação do operador em etapa posterior.


### Ajustes dos verificadores ao contrato atual da main

O CI novo expôs expectativas antigas: erro auth agora inclui `code`, criação de
episódio exige `youtube`, e texto de candidato é normalizado por linha desde a
main atual. Apenas os fixtures/assertivas foram alinhados, com respostas completas
e valores literais; a aplicação não foi revertida para satisfazer testes antigos.
O runner preserva o `/tmp` esperado pelos verificadores POSIX e passa as flags
fake-only exigidas. O helper `verify-meta-provider-contract` exige evidência real
read-only autorizada; `verify-meta-publication-fixture` exige episódio escolhido
pelo operador. Esses dois comandos operacionais não são testes herméticos e não
entram no CI. Contratos/delivery Meta continuam cobertos pelos verificadores fake.
Ubuntu 24.04 é fixado para evitar mudança implícita da ferramenta FFmpeg no runner.


### Revisão fina solicitada pelo proprietário

Conferidos public API/self-hosted media/RSS, source atual do site e admin Angular,
Guilda/Taverna, Compose e contexto central. As observações e limites constam na
baseline de arquitetura. Nenhuma alteração foi feita na origem dos dados, feed,
GUIDs, banco real ou no comando default implantado.

A expectativa antiga de status de substituição após aprovação foi substituída por
404 + ausência explícita de intents: o contrato atual só cria publicação no Save.
Não foi restaurada publicação antecipada para fazer esse teste passar.
O status Telegram agora usa a revisão de payload persistida, validada por episódio,
SHA e bytes. Teste cobre edição de título no mesmo vídeo, ACKs antigos e fonte diferente.
O worker de hashtags passa a recuperar staging de rascunhos; um teste atravessa
HTTP/fila persistida/worker com providers falsos, sem depender de listAll público.
