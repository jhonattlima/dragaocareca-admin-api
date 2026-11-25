import { z } from "zod";
import { guildCommunityPaths } from "./guild-community.openapi";
import { profilePatch, top5Input } from "../guild/community";
import { memberInput, supportInput } from "../guild/member-admin";
import {
  achievementInput,
  filmInput,
  sessionInput,
  awardInput,
} from "../guild/catalog-admin";
import { guildFilmActionInput } from "../guild/film-room";
const security = [{ guildSessionAuth: [] }];
const json = (schema: unknown) => ({ "application/json": { schema } });
const request = (schema: z.ZodType) => ({
  required: true,
  content: json(z.toJSONSchema(schema, { io: "input", target: "openapi-3.0" })),
});
const response = {
  description: "Canonical Guild domain response",
  content: json({ type: "object" }),
};
const errors = {
  "400": { description: "Invalid strict domain input" },
  "401": { description: "Guild session required" },
  "403": { description: "Guild role/ownership required" },
  "404": { description: "Resource unavailable" },
  "409": { description: "Existing identity, award or session conflicts" },
  "429": { description: "Message rate limit" },
};
const key = {
  name: "id",
  in: "path",
  required: true,
  schema: { type: "string" },
};
const operation = (summary: string) => ({
  tags: ["Guild community"],
  summary,
  security,
  responses: { "200": response, ...errors },
});
const pagination = [
  {
    name: "limit",
    in: "query",
    schema: { type: "integer", minimum: 1, maximum: 100 },
  },
  {
    name: "offset",
    in: "query",
    schema: { type: "integer", minimum: 0, maximum: 10000 },
  },
];
export const guildCommunityContractPaths = {
  ...guildCommunityPaths,
  "/v1/guild/me/auth/providers": {
    get: operation(
      "Own linked providers and configured alternatives; no provider subjects",
    ),
  },
  "/v1/guild/me/auth/oidc/start": {
    post: {
      ...operation("Start session-bound explicit account linking"),
      requestBody: request(
        z
          .object({
            provider: z.enum(["google", "telegram"]),
            redirectUri: z.url().max(2048),
            codeChallenge: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
          })
          .strict(),
      ),
    },
  },
  "/v1/guild/me/profile": {
    patch: {
      ...operation(
        "Edit own sheet; sealed mechanics and calculated fields remain protected",
      ),
      requestBody: request(profilePatch),
    },
  },
  "/v1/guild/top5": {
    ...guildCommunityPaths["/v1/guild/top5"],
    post: {
      ...operation("Approved member creates list"),
      requestBody: request(top5Input),
      responses: { "201": response, ...errors },
    },
  },
  "/v1/guild/top5/{key}": {
    ...guildCommunityPaths["/v1/guild/top5/{key}"],
    patch: {
      ...operation("Guild admin edits historical list"),
      parameters: [{ ...key, name: "key" }],
      requestBody: request(top5Input),
    },
  },
  "/v1/guild/admin/members": {
    ...guildCommunityPaths["/v1/guild/admin/members"],
    post: {
      ...operation("Guild admin pre-registers contact metadata only"),
      requestBody: request(memberInput),
      responses: { "201": response, ...errors },
    },
  },
  "/v1/guild/admin/members/{id}": {
    ...guildCommunityPaths["/v1/guild/admin/members/{id}"],
    patch: {
      ...operation("Guild admin maintains member"),
      requestBody: request(memberInput),
    },
  },
  "/v1/guild/support-periods": {
    ...guildCommunityPaths["/v1/guild/support-periods"],
    post: {
      ...operation("Guild admin records support period"),
      requestBody: request(supportInput),
      responses: { "201": response, ...errors },
    },
  },
  "/v1/guild/support-periods/{id}": {
    ...guildCommunityPaths["/v1/guild/support-periods/{id}"],
    patch: {
      ...operation("Guild admin edits support period"),
      requestBody: request(supportInput),
    },
  },
  "/v1/guild/admin/achievements": {
    get: {
      ...operation("Guild-admin achievement definitions"),
      parameters: pagination,
    },
    post: {
      ...operation(
        "Create Guild/game achievement definition without granting XP",
      ),
      requestBody: request(achievementInput),
      responses: { "201": response, ...errors },
    },
  },
  "/v1/guild/admin/achievements/{id}": {
    parameters: [key],
    get: operation("Read achievement definition"),
    patch: {
      ...operation(
        "Edit achievement definition; scope/game relation stays valid",
      ),
      requestBody: request(achievementInput),
    },
  },
  "/v1/guild/admin/member-achievements": {
    get: {
      ...operation("Guild-admin award history"),
      parameters: [
        ...pagination,
        { name: "member_id", in: "query", schema: { type: "string" } },
      ],
    },
    post: {
      ...operation(
        "Guild admin awards achievement once; actor is server-bound",
      ),
      requestBody: request(awardInput),
      responses: { "201": response, ...errors },
    },
  },
  "/v1/guild/admin/member-achievements/{id}": {
    parameters: [key],
    delete: {
      ...operation("Guild admin revokes award and audits removal"),
      responses: { "204": { description: "Award revoked" }, ...errors },
    },
  },
  "/v1/guild/member-achievements": {
    get: {
      ...operation(
        "Public active-member awards, excluding inactive definitions",
      ),
      security: [],
      parameters: [
        ...pagination,
        { name: "member_id", in: "query", schema: { type: "string" } },
      ],
    },
  },
  "/v1/guild/admin/audit": {
    get: {
      ...operation("Private Guild-admin audit history"),
      parameters: pagination,
    },
  },
  "/v1/guild/films": {
    ...guildCommunityPaths["/v1/guild/films"],
    post: {
      ...operation("Guild admin adds catalog film"),
      requestBody: request(filmInput),
      responses: { "201": response, ...errors },
    },
  },
  "/v1/guild/films/{key}": {
    ...guildCommunityPaths["/v1/guild/films/{key}"],
    patch: {
      ...operation("Guild admin edits film by ID"),
      requestBody: request(filmInput),
    },
  },
  "/v1/guild/film-sessions": {
    ...guildCommunityPaths["/v1/guild/film-sessions"],
    post: {
      ...operation("Guild admin creates unique film session"),
      requestBody: request(sessionInput),
      responses: { "201": response, ...errors },
    },
  },
  "/v1/guild/film-sessions/{id}": {
    parameters: [key],
    patch: {
      ...operation("Guild admin updates session"),
      requestBody: request(sessionInput),
    },
  },
  "/v1/guild/film-club": {
    get: operation(
      "Authenticated film shelf, cached catalog metadata, watch progress and published ratings",
    ),
  },
  "/v1/guild/film-club/{slug}": {
    parameters: [{ ...key, name: "slug" }],
    get: {
      ...operation(
        "Film conversation with permission-aware version; no private contact fields",
      ),
      parameters: [
        { name: "v", in: "query", schema: { type: "string", maxLength: 128 } },
      ],
    },
    post: {
      ...operation("Seen/progress/message/reaction/moderation transaction"),
      requestBody: request(guildFilmActionInput),
    },
  },
  "/v1/guild/birthdays": {
    get: operation("Approved-member birthday calendar excluding hidden dates"),
  },
  "/v1/guild/birthdays/date": {
    post: {
      ...operation("Set own month/day visibility"),
      requestBody: {
        required: true,
        content: json({
          type: "object",
          additionalProperties: false,
          required: ["md", "hidden"],
          properties: {
            md: {
              type: "string",
              maxLength: 5,
              description: "Empty or valid MM-DD; leap day allowed",
            },
            hidden: { type: "boolean" },
          },
        }),
      },
    },
  },
  "/v1/guild/birthdays/wishes": {
    get: {
      ...operation(
        "Visible birthday-wall messages from approved active members",
      ),
      parameters: [
        ...pagination,
        { name: "recipient", in: "query", schema: { type: "string" } },
      ],
    },
  },
  "/v1/guild/birthdays/wish": {
    post: {
      ...operation(
        "Upsert one wish per recipient/author/year, or authorized removal",
      ),
      requestBody: {
        required: true,
        content: json({
          type: "object",
          additionalProperties: false,
          properties: {
            recipient: { type: "string" },
            body: { type: "string", maxLength: 600 },
            remove: {
              type: "string",
              description:
                "Existing wish ID; author, recipient or Guild-admin only",
            },
          },
        }),
      },
    },
  },
};
