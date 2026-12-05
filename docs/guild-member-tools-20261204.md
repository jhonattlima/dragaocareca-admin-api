# Contas vinculadas, Papaco/Odac e medalhas de XP

Base desta entrega atualizada: `main` (`1cbebee`), consolidada pelo mantenedor
em 04/12/2026. A branch recebeu essa versão por merge, preservando as atualizações
de feed e YouTube. Revisar/publicar pela `main` atual e pelo processo do deploy.

## Banco e ativação

Executar `npm ci`, `npm run typecheck`, `npm run verify:guild-member-tools`.
Após backup do SQLite e dos arquivos, usar `npm run migrate:guild -- --database
/caminho/absoluto/copia.sqlite` para conferir, depois o mesmo comando com `--apply`
no ambiente correto. A migração 009
depende de 001–008 e é transacional, versionada e repetível. Confirmar os argumentos
de caminho no `src/scripts/migrate-guild.ts`; nunca apontar o teste ao banco real.

009 cria o registro de vinculações, as regras de XP e o fechamento anual.
Associa Papaco a Eliel (`a8r5k9kep27eru9`) e Odac a `5563a32f1fd5c97` quando esses
cadastros existem. Vínculos conflitantes interrompem a migração; fotos pessoais
são preservadas. Os atlas e as medalhas WebP acompanham o commit do site.

## Vincular duas contas da mesma pessoa

Somente sessão ativa de administrador da Guilda pode usar:

- `POST /v1/guild/admin/member-merges/preview` com `source_id` (duplicada) e
  `target_id` (antiga).
- `POST /v1/guild/admin/member-merges` com os mesmos IDs e a `revision` retornada.

Uma prévia desatualizada exige nova conferência. O destino deve ser a conta mais
antiga, ativa e aprovada. Não é permitido arquivar a própria sessão administrativa.
Nome, ficha, personagem, retrato e tempo anterior do destino continuam autoritativos.
Identidades Google/Telegram, contatos, históricos e arquivos são transferidos.
Registros exclusivos repetidos mantêm a versão antiga; a versão da duplicata
continua no banco arquivado, com resumo e snapshot para auditoria. Nenhum registro
é apagado. Eventos de XP repetidos não pagam duas vezes. A duplicata é bloqueada,
suas sessões/tickets são invalidados e sai da lista administrativa normal.
Novo login Google passa a resolver para a conta antiga. Repetir a mesma operação
é seguro. A conta real de Amanayara **não foi vinculada nesta entrega**: selecionar
Cereza como destino e Amanayara como duplicata na tela autenticada, após integração.

## XP

- 1.000: Incomum (verde); reutiliza a definição existente `1.000 XP` e preserva sua
  imagem original, preenchendo o novo ícone apenas quando necessário.
- 10.000: Raro (azul).
- 50.000: Épico (roxo).
- Campeão de XP do ano: Lendário (dourado), uma definição por ano.

O crédito de XP concede os marcos na mesma transação. A rotina de reconciliação
também alcança membros que já passaram dos limites; executa ao iniciar e a cada
minuto, somente quando 009 estiver aplicada. Não concede XP por ganhar medalha.
Medalhas já conquistadas não são retiradas automaticamente ao estornar XP.

Regra anual adotada: ano civil encerrado em Brasília, desde 2026; mesmos filtros
do ranking (ativos, aprovados, sem bancada, créditos estornados excluídos).
Todos os empatados no primeiro lugar recebem a medalha. Fecha uma única vez após
a virada; alterações posteriores do histórico não reabrem anos já fechados.

## Verificação

`verify:guild-member-tools` usa SQLite em memória: preservação da conta antiga,
login Google transferido, sessões/tickets/connection expirados, conflitos de
avaliação preservados, tentativas repetidas, prévia alterada, permissões, marcos,
medalha existente, virada de ano de Brasília e integridade de chaves estrangeiras.
Não usa contas nem credenciais reais. Nenhum deploy foi executado.
