# Vinculação de contas e notificações: preflight para o operador

Adição local de 08/12/2026: o migrador também inclui
`010-guild-december-characters`, depois da009, para vincular Seyffert e Kandrik
aos IDs públicos atuais confirmados. É uma transação explícita, com rollback
em conflito e preservação de fotos customizadas/XP/apoio. Contas ausentes são
relatadas em `missing` e não são criadas por essa migração. Rever `assigned` e
`missing` no ensaio; o vínculo pode ser feito pelo admin em um banco novo.
API, V2 e Colyseus precisam conhecer os dois novos IDs no rollout coordenado.

Revisão local de 07/12/2026, baseada na API `a0b91c0` e no consumidor V2
`3d003cb`. Essas refs identificam código consultado, **não comprovam deploy**.
Nenhuma conta real foi vinculada, nenhum push foi entregue e nenhum comando
de produção foi executado nesta revisão.

## O que foi corrigido localmente

O cliente envia `PushSubscription.toJSON()`. Esse DTO inclui `endpoint`,
`expirationTime` e `keys`; o schema estrito da API rejeitava `expirationTime`.
A API agora aceita esse metadado opcional como `null` ou número finito não
negativo até `Number.MAX_SAFE_INTEGER`, inclusive frações de milissegundo.
Após validação, normaliza a assinatura para `endpoint` e `keys`, que continuam
como os únicos campos persistidos/enviados ao dispatcher. O prazo informado
pelo navegador não passa a decidir validade da assinatura no servidor.

Campos desconhecidos e chaves malformadas continuam rejeitados. A lista
permitida de endpoints HTTPS de push e as restrições de credenciais, porta,
fragmento e origem permanecem iguais. Não há alteração de VAPID, serviço de
envio ou domínio da API.

Referências: [DTO do navegador](https://developer.mozilla.org/en-US/docs/Web/API/PushSubscription/toJSON),
[tipo de expirationTime](https://developer.mozilla.org/en-US/docs/Web/API/PushSubscription/expirationTime).

## Vinculação: distinguir autorização de provisionamento

O backend já dispõe de preview e confirmação em:

- `POST /v1/guild/admin/member-merges/preview`
- `POST /v1/guild/admin/member-merges`

As duas rotas exigem uma sessão opaca ativa da Guilda com papel `admin`.
O proxy V2 resolve `dc_guild_session`/`__Host-dc_guild_session` e encaminha
`Authorization: Bearer guild_...`; um JWT de administrador do podcast é outro
limite de autenticação. O proxy também mantém sua verificação de mesma origem.
Não compartilhar cookies, tokens ou cabeçalhos completos no diagnóstico.

| Resposta | Interpretação |
| --- | --- |
| `401` | Sessão da Guilda ausente, inválida, expirada ou revogada. |
| `403` | Papel/estado sem autorização de administrador da Guilda. |
| `404` | Conferir se a release/rota correta está disponível e se o proxy aponta para ela. |
| `503`, código `member_tools_not_provisioned` | A rota existe e a sessão passou; a migração `009-guild-member-tools` não corresponde ao checksum esperado por esse código. |
| `409`, código `merge_preview_changed` | Os dados mudaram após a prévia ou faltou sua revisão; abrir nova prévia antes de confirmar. |

O `503` deliberado não foi removido. Não há DDL em requests ou inicialização,
fallback para PocketBase nem sucesso otimista quando falta uma migração.
Contas e conflitos só são alterados por confirmação explícita com a revisão
da prévia; a conta mais antiga permanece autoritativa.

## Sequência de preflight para Jhonat executar depois

Estas são instruções para uma etapa operacional futura, não autorização para
SSH, migração, restart ou deploy. Confirmar a configuração efetiva e aprovar a
sequência exata conforme a política do deploy antes de tocar a VPS.

1. Identificar a release realmente executada pela API e a release da Guilda
   V2, separando commit de código, ID/digest de imagem e configuração ativa.
   Conferir o proxy da Guilda e os métodos/rotas acima. Não deduzir rollout a
   partir de um PR mergeado.
2. Identificar o SQLite correto sem copiar `.env` ou expor seu conteúdo.
   Preparar backup consistente e checksum pelo procedimento aprovado. Primeiro
   ensaiar em **cópia isolada**, nunca no banco usado pela prévia local desta
   revisão nem em um arquivo escolhido por suposição.
3. Com o código compilado da release que será usada, inspecionar a cópia com o
   comando existente, que exige caminho absoluto e abre o banco em somente
   leitura quando falta `--apply`:

   ```bash
   node dist/scripts/migrate-guild.js --database /CAMINHO_ABSOLUTO/copia-isolada.sqlite
   ```

   Conferir `memberTools.version`, `memberTools.ready` e as migrações anteriores,
   especialmente `008-guild-legacy-top5`. Não enviar o banco nem saída com dados
   pessoais. Essa ferramenta não precisa importar `.env`.
4. Se `009` estiver pendente, revisar e ensaiar a **migração já existente**:

   ```bash
   # Escreve SOMENTE na cópia isolada indicada; executar depois de revisar o ensaio.
   node dist/scripts/migrate-guild.js --database /CAMINHO_ABSOLUTO/copia-isolada.sqlite --apply
   node dist/scripts/migrate-guild.js --database /CAMINHO_ABSOLUTO/copia-isolada.sqlite
   ```

   `--apply` considera as migrações `001` a `010` em ordem; não é um comando
   exclusivo de merge. A `009` cria histórico de vinculações e regras/prêmios de
   XP, além das atribuições de personagens de dezembro previstas no código.
   Rever esses efeitos e os checksums antes de qualquer aplicação real. Repetir
   o ensaio deve ser no-op. Se houver checksum divergente, parar e investigar;
   não apagar o registro da migração nem criar DDL para contornar o bloqueio.
5. Somente depois do ensaio, backup, revisão e autorização operacional, planejar
   aplicação no banco correto e rollout coordenado. Esta revisão local não os
   executou. Não iniciar dois runtimes `combined` nem dois escritores da Taverna.
6. Após o provisionamento aprovado, usar um administrador da Guilda para abrir
   a prévia, verificar alvo mais antigo e conflitos, e confirmar apenas o par
   revisado. Nenhuma confirmação de pessoas reais faz parte deste trabalho.

## Pré-requisitos separados de push nativo

A V2 registra a assinatura na API, mas mantém o emissor em
`/api/internal/push`. A configuração VAPID (`WEB_PUSH_PUBLIC_KEY`,
`WEB_PUSH_PRIVATE_KEY`, `WEB_PUSH_SUBJECT`) e `PUSH_DISPATCH_SECRET` pertence
à configuração desse runtime; a origem exata da Guilda deve constar em
`GUILD_ALLOWED_ORIGINS` da API. Conferir também o destino privado configurado
em `PUSH_DISPATCH_URL` e a chave correspondente, sem divulgar valores secretos.
O worker da API é opt-in: `GUILD_NOTIFICATION_WORKER_ENABLED` precisa estar
habilitado em um único runtime responsável por background. O default é
desabilitado; registrar uma assinatura não ativa esse worker automaticamente.
Essa configuração real não foi lida ou alterada nesta revisão local.

Registro aceito pela API não comprova entrega no Android. A permissão deve ser
solicitada por ação do usuário em contexto seguro, com service worker ativo;
chaves, dispatcher, provedor e dispositivo ainda precisam de teste real
autorizado. A correção local não gera notificações de teste em contas reais.

## Evidência reproduzível sem dados reais

Depois de `npm run typecheck` e `npm run build`, executar os verificadores
compilados com ambiente de fixture. No PowerShell:

```powershell
$env:NODE_ENV='development'
$env:DISABLE_BACKGROUND_WORKERS='true'
$env:FEED_BASE_LINK='https://example.test'
$env:FEED_AUDIO_BASE='https://example.test/audio'
$env:FEED_IMAGE_BASE='https://example.test/images'
$env:FEED_TITLE='Fixture'
$env:FEED_DESCRIPTION='Fixture'
$env:FEED_SITE='https://example.test'
$env:GUILD_ALLOWED_ORIGINS='https://guilda-v2.76.13.229.58.nip.io'
node dist/scripts/verify-guild-notifications.js
node dist/scripts/verify-guild-member-tools.js
node dist/scripts/verify-guild-auth.js
node dist/scripts/verify-guild-auth-http.js
```

O verificador de member tools inclui o novo ensaio HTTP contra routers reais,
sessões opacas sintéticas, SQLite em memória e porta efêmera em `127.0.0.1`.
Cobre ausência da `009` com `503` e sem DDL, aplicação explícita na fixture,
autorização, conta mais antiga, prévia desatualizada, confirmação/idempotência,
revogação da conta duplicada e registro do DTO normal do navegador. O verificador
de notificações também cobre `expirationTime` omitido/nulo/numérico, tipos
inválidos, campos extras, rollback de preferências e endpoints inseguros.
Nenhum deles inicializa workers ou precisa de OAuth/provedores reais.
