import type { RequestHandler } from "express";
import type { DatabaseSync } from "node:sqlite";
import {
  authenticateGuildSession,
  GuildAuthError,
  type GuildPrincipal,
} from "./auth";

export function guildMemberGuard(
  database: () => DatabaseSync,
  required: "session" | "member" | "guilder" | "admin" = "member",
): RequestHandler {
  return (req, res, next) => {
    try {
      const principal = authenticateGuildSession(
        database(),
        req.headers.authorization,
      );
      if (required !== "session" && principal.role === "pending")
        throw new GuildAuthError("membership_pending", 403);
      if (
        required === "guilder" &&
        !["guilder", "admin"].includes(principal.role)
      )
        throw new GuildAuthError("guilder_required", 403);
      if (required === "admin" && principal.role !== "admin")
        throw new GuildAuthError("guild_admin_required", 403);
      res.locals.guild = principal;
      next();
    } catch (error) {
      if (error instanceof GuildAuthError) {
        res.status(error.status).json({ code: error.code });
        return;
      }
      next(error);
    }
  };
}
export function guildPrincipal(
  locals: Record<string, unknown>,
): GuildPrincipal {
  return locals.guild as GuildPrincipal;
}
