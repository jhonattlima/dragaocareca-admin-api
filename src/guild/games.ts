/** Catalog preserves the source soon flags; readiness is supplied by the router. */
export const guildGameCatalog = [
  { key: "palavra", title: "Palavra", cadence: "daily", playable: true },
  { key: "desafio", title: "Desafio", cadence: "daily", playable: true },
  { key: "trivia", title: "Trivia", cadence: "daily", playable: false },
  { key: "quem-disse", title: "Quem disse", cadence: "daily", playable: false },
] as const;
