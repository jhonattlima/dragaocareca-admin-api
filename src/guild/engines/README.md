# Daily game engines

Ported from site-v2 `pocketbase/pb_hooks/lib/games` at baselinee4a06c9 (unchanged throughd8a3f31). Preserve content, seeded daily draws, grading and public view masking. CommonJS is retained for characterized rule parity; TypeScript copies these dependency-free modules through allowJs, while the typed API gateway validates commands/results and owns authentication/state/XP.

Removed all JSVM/PocketBase/network dependencies. `common.episodes(context)` consumes only a published corpus provided by the API. Desafio reads a plain sanitized own-sheet object (`ctx.profile`), not an SDK auth record. No filesystem, credentials, SQL, browser state or provider calls exist in these engines. Upcoming Trivia/Quem-disse source flags remain disabled until their original readiness changes; engine presence alone does not activate them.
