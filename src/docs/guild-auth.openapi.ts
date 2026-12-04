const json = (schema: unknown) => ({ "application/json": { schema } });
const ok = (schema: unknown) => ({
  description: "Successful Guild operation",
  content: json(schema),
});
const base = { type: "object", additionalProperties: false };
const string = { type: "string" };
const commonErrors = {
  "400": { description: "Invalid flow or request" },
  "401": { description: "Invalid or expired member session/provider token" },
  "403": { description: "Verified contact or active membership required" },
  "404": { description: "Member or authorized file unavailable" },
  "409": { description: "Ambiguous contact or conflicting identity" },
  "429": { description: "Login start rate limit" },
  "503": { description: "Guild auth schema/provider not configured" },
};
export const guildAuthPaths = {
  "/v1/guild/auth/providers": {
    get: {
      tags: ["Guild authentication"],
      security: [],
      responses: {
        "200": ok({
          ...base,
          properties: {
            providers: {
              type: "array",
              items: { type: "string", enum: ["telegram", "google"] },
            },
            sessionSeconds: { type: "integer" },
          },
        }),
        ...commonErrors,
      },
    },
  },
  "/v1/guild/auth/phone/channels": {
    get: {
      tags: ["Guild authentication"],
      summary:
        "Optional phone OTP channels; empty until a delivery provider is configured",
      security: [],
      responses: {
        "200": ok({
          ...base,
          properties: { channels: { type: "array", items: string } },
        }),
        ...commonErrors,
      },
    },
  },
  "/v1/guild/auth/oidc/start": {
    post: {
      tags: ["Guild authentication"],
      security: [],
      requestBody: {
        required: true,
        content: json({
          ...base,
          required: ["provider", "redirectUri", "codeChallenge"],
          properties: {
            provider: { type: "string", enum: ["telegram", "google"] },
            redirectUri: { type: "string", format: "uri" },
            codeChallenge: { type: "string", pattern: "^[A-Za-z0-9_-]{43}$" },
          },
        }),
      },
      responses: {
        "200": ok({
          ...base,
          properties: {
            flowId: string,
            state: string,
            authorizationUrl: { type: "string", format: "uri" },
            expiresAt: { type: "string", format: "date-time" },
          },
        }),
        ...commonErrors,
      },
    },
  },
  "/v1/guild/auth/oidc/finish": {
    post: {
      tags: ["Guild authentication"],
      security: [],
      requestBody: {
        required: true,
        content: json({
          ...base,
          required: ["flowId", "state", "code", "verifier"],
          properties: {
            flowId: string,
            state: string,
            code: string,
            verifier: string,
          },
        }),
      },
      responses: {
        "200": ok({
          type: "object",
          properties: {
            token: {
              type: "string",
              description:
                "Opaque Guild-only bearer token; never a podcast-admin JWT",
            },
            expiresAt: { type: "string", format: "date-time" },
            record: {
              type: "object",
              description: "Private own-member profile",
            },
          },
        }),
        ...commonErrors,
      },
    },
  },
  "/v1/guild/me": {
    get: {
      tags: ["Guild authentication"],
      security: [{ guildSessionAuth: [] }],
      responses: {
        "200": ok({
          type: "object",
          properties: {
            profile: {
              type: "object",
              description: "Own profile and private contact data only",
            },
          },
        }),
        ...commonErrors,
      },
    },
  },
  "/v1/guild/auth/logout": {
    post: {
      tags: ["Guild authentication"],
      security: [{ guildSessionAuth: [] }],
      responses: {
        "204": { description: "Current Guild session revoked" },
        ...commonErrors,
      },
    },
  },
  "/v1/guild/files/{fileId}": {
    get: {
      tags: ["Guild authentication"],
      security: [{ guildSessionAuth: [] }],
      parameters: [
        { name: "fileId", in: "path", required: true, schema: string },
      ],
      responses: {
        "200": {
          description:
            "Authorized image stream; private files never redirect to a public URL",
        },
        ...commonErrors,
      },
    },
  },
};
