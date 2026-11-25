import { z } from "zod";
import { guildGameCommand } from "../guild/game-play";
import { healthInput } from "../guild/health-quests";
import {
  manualQuestInput,
  manualSubmissionInput,
} from "../guild/manual-quests";
import { scrollInput, eventInput } from "../guild/events";
const security = [{ guildSessionAuth: [] }];
const operation = (summary: string, schema?: z.ZodType) => ({
  tags: ["Guild progression"],
  summary,
  security,
  ...(schema
    ? {
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: z.toJSONSchema(schema, {
                io: "input",
                target: "openapi-3.0",
              }),
            },
          },
        },
      }
    : {}),
  responses: {
    200: { description: "Canonical domain response" },
    400: { description: "Invalid input" },
    401: { description: "Member session required" },
    403: { description: "Role or ownership required" },
    409: { description: "Duplicate, stale state or eligibility conflict" },
  },
});
const resource = (name: string, schema: z.ZodType) => ({
  [name]: { post: operation("Create " + name, schema) },
  [name + "/{id}"]: {
    parameters: [
      { name: "id", in: "path", required: true, schema: { type: "string" } },
    ],
    patch: operation("Edit " + name, schema),
  },
});
export const guildProgressionPaths = {
  "/v1/guild/tavern/tickets": {
    post: operation(
      "Issue60second opaque single-use entry ticket for assigned approved member",
    ),
  },
  "/v1/guild/games/{key}": {
    parameters: [
      {
        name: "key",
        in: "path",
        required: true,
        schema: { type: "string", enum: ["palavra", "desafio"] },
      },
    ],
    get: operation("Current immutable daily game public view"),
    post: operation(
      "Versioned move with bound UUID retry receipt",
      guildGameCommand,
    ),
  },
  "/v1/guild/quests/health/{kind}": {
    parameters: [
      {
        name: "kind",
        in: "path",
        required: true,
        schema: { type: "string", enum: ["fruit", "blood"] },
      },
    ],
    post: operation(
      "Purpose-bound private health proof and atomic XP",
      healthInput,
    ),
  },
  "/v1/guild/rankings": {
    get: operation(
      "Member aggregate scores; no private support periods or answers",
    ),
  },
  "/v1/guild/quests/{key}/submit": {
    parameters: [
      { name: "key", in: "path", required: true, schema: { type: "string" } },
    ],
    post: operation(
      "Static task/quiz with source availability guard",
      z
        .object({
          answers: z
            .array(z.number().int().min(-1).max(100))
            .max(100)
            .default([]),
        })
        .strict(),
    ),
  },
  ...resource("/v1/guild/manual-quests", manualQuestInput),
  ...resource("/v1/guild/scrolls", scrollInput),
  ...resource("/v1/guild/events", eventInput),
  "/v1/guild/manual-quests": {
    get: operation("Eligible published manual quests"),
    post: operation("Create manual quest", manualQuestInput),
  },
  "/v1/guild/events": {
    get: operation("Active/countdown events with own progress"),
    post: operation("Create event", eventInput),
  },
  "/v1/guild/me/manual-submissions": {
    get: operation("Own manual quest submissions"),
  },
  "/v1/guild/admin/manual-quests": {
    get: operation("Guild-admin manual quest definitions"),
  },
  "/v1/guild/admin/manual-submissions": {
    get: operation("Guild-admin manual quest submissions"),
  },
  "/v1/guild/manual-submissions": {
    post: operation(
      "Submit eligible quest; server-owned XP and once-only cycle",
      manualSubmissionInput,
    ),
  },
  "/v1/guild/manual-submissions/{id}/revoke": {
    parameters: [
      { name: "id", in: "path", required: true, schema: { type: "string" } },
    ],
    post: operation(
      "Append one XP reversal; preserve original grant",
      z.object({ reason: z.string().trim().min(1).max(1000) }).strict(),
    ),
  },
  "/v1/guild/quests/health": {
    get: operation("Own or explicitly shared health submissions"),
  },
  "/v1/guild/admin/events/overview": {
    get: operation("Guild-admin event and mission management read model"),
  },
  "/v1/guild/admin/events/participation": {
    get: operation("Guild-admin participation; no hidden game state"),
  },
  "/v1/guild/me/scroll-discoveries": {
    get: operation("Own immutable scroll discovery snapshots"),
  },
};
