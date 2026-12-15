# Feat-20 — Limpar candidatos de trailer não usados após Save

## Resultado
Após salvar um episódio com sucesso, apagar os arquivos privados dos candidatos que não foram promovidos como trailer final. Preservar o candidato realmente usado e os registros de auditoria no SQLite.

## Regras de segurança
- Executar somente depois da persistência do episódio e, em episódios novos, do consumo da reserva de rascunho.
- Identificar o candidato usado pelo hash do trailer canônico combinado ao candidato da promoção confirmada mais recente. Upload manual não preserva candidatos gerados.
- Invalidar candidatos restantes na mesma transação que cria as intenções duráveis de limpeza; workers em andamento não podem marcá-los como prontos.
- A limpeza respeita leases locais do worker e retenta falhas usando `trailer_candidate_file_cleanup`.
- Promoções não concluídas permanecem protegidas. Entre journals confirmados, apenas a revisão mais recente por episódio é reconciliada no startup; os anteriores seguem como histórico.
- Manter versões, decisões, tentativas, hashes e journals no banco para auditoria.
- Uma falha de limpeza não transforma um Save concluído em erro.

## Escopo
Admin API: repositório de candidatos, serviço de limpeza, recuperação do journal, rotas POST/PUT de episódio e verificador `verify:trailer-candidate-lifecycle`. Nenhuma mudança em contrato de frontend, schema, dados de produção ou configuração.

## Verificação
`npm run verify:trailer-candidate-lifecycle`, `npm run typecheck`, `npm run build`.
