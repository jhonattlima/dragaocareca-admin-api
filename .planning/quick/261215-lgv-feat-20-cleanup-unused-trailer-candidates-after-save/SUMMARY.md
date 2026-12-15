---
status: complete
feature: Feat-20-cleanup-unused-trailer-candidates-after-save
completed: 2026-12-15
---

# Feat-20 — Implementação concluída localmente

O Save bem-sucedido agora invalida candidatos não usados, cria intents duráveis de limpeza e tenta remover seus diretórios privados. O candidato cujo output corresponde ao trailer canônico promovido fica preservado. A fila respeita workers ativos e mantém tentativas, decisões, hashes e journals no banco.

A recuperação de promoção agora reconcilia apenas o journal confirmado mais recente de cada episódio; journals anteriores continuam como histórico e podem perder os arquivos candidatos antigos sem bloquear o startup.

Validação: `npm run verify:trailer-candidate-lifecycle`, `npm run typecheck` e `npm run build` passaram. A mudança está em branch local; não foi implantada em produção.
