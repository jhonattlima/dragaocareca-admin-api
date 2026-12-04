const member = [{ guildSessionAuth: [] }];
const json = (schema: unknown) => ({ "application/json": { schema } });
const errors = {
  "400": { description: "Invalid input or image" },
  "401": { description: "Guild session required" },
  "403": {
    description: "Ownership, role, purpose or sealed-sheet restriction",
  },
  "404": { description: "Resource unavailable" },
  "409": { description: "Contact already defined or unavailable" },
  "503": { description: "Required additive schema unavailable" },
};
const key = {
  name: "key",
  in: "path",
  required: true,
  schema: { type: "string" },
};
const success = {
  description: "Canonical Guild resource",
  content: json({ type: "object" }),
};
const body = {
  required: true,
  content: json({
    type: "object",
    description:
      "Strict domain input; identity, XP, role and imported history are never client-writable",
  }),
};
export const guildCommunityPaths = {
  "/v1/guild/me/profile": {
    patch: {
      tags: ["Guild community"],
      summary: "Edit own character sheet; sealed mechanics remain locked",
      security: member,
      requestBody: body,
      responses: { "200": success, ...errors },
    },
  },
  "/v1/guild/me/contact-email": {
    post: {
      tags: ["Guild community"],
      summary: "Add first contact email without asserting provider ownership",
      security: member,
      requestBody: {
        required: true,
        content: json({
          type: "object",
          additionalProperties: false,
          required: ["email"],
          properties: { email: { type: "string", format: "email" } },
        }),
      },
      responses: { "200": success, ...errors },
    },
  },
  "/v1/guild/members": {
    get: {
      tags: ["Guild community"],
      summary: "Member directory without private contacts",
      security: member,
      parameters: [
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
        {
          name: "search",
          in: "query",
          schema: { type: "string", maxLength: 100 },
        },
      ],
      responses: { "200": success, ...errors },
    },
  },
  "/v1/guild/members/{key}": {
    get: {
      tags: ["Guild community"],
      summary: "Visible character sheet by ID or slug",
      security: member,
      parameters: [key],
      responses: { "200": success, ...errors },
    },
  },
  "/v1/guild/top5": {
    get: {
      tags: ["Guild community"],
      summary: "Public historical Top5 lists; creation requires approved membership",
      security: [],
      responses: { "200": success, ...errors },
    },
    post: {
      tags: ["Guild community"],
      summary: "Create own list with exactly five distinct games",
      security: member,
      requestBody: body,
      responses: { "201": success, ...errors },
    },
  },
  "/v1/guild/top5/{key}": {
    get: {
      tags: ["Guild community"],
      security: [],
      parameters: [key],
      responses: { "200": success, ...errors },
    },
    patch: {
      tags: ["Guild community"],
      summary:
        "Administrator edits list while preserving legacy identity/dates",
      security: member,
      parameters: [key],
      requestBody: body,
      responses: { "200": success, ...errors },
    },
    delete: {
      tags: ["Guild community"],
      security: member,
      parameters: [key],
      responses: {
        "204": {
          description: "Administrator deletes list and action is audited",
        },
        ...errors,
      },
    },
  },
  "/v1/guild/files/upload": {
    post: {
      tags: ["Guild community"],
      summary:
        "Upload one JPEG/PNG/WebP, max2MiB, bound to member and explicit purpose",
      security: member,
      requestBody: {
        required: true,
        content: {
          "multipart/form-data": {
            schema: {
              type: "object",
              required: ["file", "purpose"],
              properties: {
                file: { type: "string", format: "binary" },
                purpose: {
                  type: "string",
                  enum: [
                    "avatar",
                    "top5",
                    "achievement",
                    "film",
                    "fruit",
                    "blood",
                    "manual",
                  ],
                },
              },
            },
          },
        },
      },
      responses: {
        "201": success,
        "413": { description: "File exceeds2MiB" },
        ...errors,
      },
    },
  },

  "/v1/guild/admin/members": {
    get: {
      tags: ["Guild community"],
      summary: "Guild-admin member directory including private contacts",
      security: member,
      responses: { "200": success, ...errors },
    },
    post: {
      tags: ["Guild community"],
      summary:
        "Pre-register member contacts without creating provider identity",
      security: member,
      requestBody: body,
      responses: { "201": success, ...errors },
    },
  },
  "/v1/guild/admin/members/{id}": {
    parameters: [{ ...key, name: "id" }],
    get: {
      tags: ["Guild community"],
      security: member,
      responses: { "200": success, ...errors },
    },
    patch: {
      tags: ["Guild community"],
      summary:
        "Guild-admin maintenance; no self-demotion or calculated XP changes",
      security: member,
      requestBody: body,
      responses: { "200": success, ...errors },
    },
  },
  "/v1/guild/admin/email-status": {
    get: {
      tags: ["Guild community"],
      summary: "Guild-admin contact-presence flags",
      security: member,
      responses: { "200": success, ...errors },
    },
  },
  "/v1/guild/support-periods": {
    get: {
      tags: ["Guild community"],
      summary: "Own or Guild-admin private support history",
      security: member,
      responses: { "200": success, ...errors },
    },
    post: {
      tags: ["Guild community"],
      summary: "Guild-admin creates support period",
      security: member,
      requestBody: body,
      responses: { "201": success, ...errors },
    },
  },
  "/v1/guild/support-periods/{id}": {
    parameters: [{ ...key, name: "id" }],
    patch: {
      tags: ["Guild community"],
      security: member,
      requestBody: body,
      responses: { "200": success, ...errors },
    },
    delete: {
      tags: ["Guild community"],
      security: member,
      responses: {
        "204": { description: "Guild-admin removal audited" },
        ...errors,
      },
    },
  },
  "/v1/guild/films": {
    get: {
      tags: ["Guild community"],
      summary: "Public film catalog",
      security: [],
      responses: { "200": success, ...errors },
    },
  },
  "/v1/guild/films/{key}": {
    parameters: [key],
    get: {
      tags: ["Guild community"],
      security: [],
      responses: { "200": success, ...errors },
    },
  },
  "/v1/guild/film-sessions": {
    get: {
      tags: ["Guild community"],
      security: [],
      responses: { "200": success, ...errors },
    },
  },
  "/v1/guild/public/reviews": {
    get: {
      tags: ["Guild community"],
      summary:
        "Published reviews from active Guilders; no private contact fields",
      security: [],
      responses: { "200": success, ...errors },
    },
  },
  "/v1/guild/film-reviews": {
    get: {
      tags: ["Guild community"],
      summary: "Own or Guild-admin review history",
      security: member,
      responses: { "200": success, ...errors },
    },
    post: {
      tags: ["Guild community"],
      summary: "Own Guilder review and transactional once-only film XP",
      security: member,
      requestBody: body,
      responses: { "201": success, ...errors },
    },
  },
  "/v1/guild/film-reviews/{id}": {
    parameters: [{ ...key, name: "id" }],
    patch: {
      tags: ["Guild community"],
      summary: "Edit own review without changing author/film/history",
      security: member,
      requestBody: body,
      responses: { "200": success, ...errors },
    },
    delete: {
      tags: ["Guild community"],
      summary:
        "Guild-admin removes review; historical reward is not paid again on re-creation",
      security: member,
      responses: {
        "204": { description: "Review removal audited" },
        ...errors,
      },
    },
  },
  "/v1/guild/me/xp-ledger": {
    get: {
      tags: ["Guild community"],
      summary: "Private own progression ledger",
      security: member,
      responses: { "200": success, ...errors },
    },
  },
  "/v1/guild/public/legacy-images/{kind}/{record}/{filename}": {
    parameters: ["kind", "record", "filename"].map((name) => ({
      ...key,
      name,
    })),
    get: {
      tags: ["Guild community"],
      summary: "Allowlisted legacy public image reference to canonical file ID",
      security: [],
      responses: { "200": success, ...errors },
    },
  },
};
