# Feat-20 — Cleanup de candidatos após salvar o episódio

Depois que o Save conclui a persistência do episódio e a promoção dos arquivos, a API calcula o SHA-256 do trailer canônico e compara com a última promoção confirmada. Se ela veio de um candidato gerado, somente esse candidato é preservado. Upload manual ou trailer ausente significa que nenhum candidato será mantido.

Os demais candidatos do episódio são marcados como `superseded` e entram na fila durável `trailer_candidate_file_cleanup`. Isso também invalida jobs ainda pendentes, impede que um render atrasado volte a ficar pronto e deixa a exclusão dos arquivos aguardar qualquer lease ativo do worker. Falhas na remoção continuam na fila para uma nova tentativa e não falham o Save.

As linhas do candidato, decisões, tentativas, hashes e journals são preservadas para auditoria. Journals de promoção não concluídos continuam protegidos. No startup, a API reconcilia o journal confirmado mais recente por episódio; registros confirmados anteriores são históricos e não devem exigir que o arquivo antigo continue existindo.

Aplicado aos fluxos de Save de episódio novo (POST) e edição (PUT). Não há limpeza retroativa de dados de produção nesta feature.

Implementation review: [Admin API PR #26](https://github.com/jhonattlima/dragaocareca-admin-api/pull/26); ecosystem tracking: [PR #32](https://github.com/jhonattlima/dragaocareca-ecosystem/pull/32).
