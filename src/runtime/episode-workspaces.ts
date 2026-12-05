import fs from "node:fs/promises";
import { config } from "../config/env";
import { episodeRepository } from "../database/repositories/episode.repository";

// Public listAll deliberately excludes drafts. Background AI must also recover
// numeric staging workspaces, before the operator finalizes the episode.
export const episodeWorkspaceIds = async (): Promise<number[]> => {
  const ids = new Set(episodeRepository.listAll().map((episode) => episode.episodeId));
  const entries = await fs.readdir(config.media.episodesStagingDir, { withFileTypes: true })
    .catch((error: NodeJS.ErrnoException) => { if (error.code === "ENOENT") return []; throw error; });
  for (const entry of entries) {
    const id = Number(entry.name);
    if (entry.isDirectory() && /^\d+$/.test(entry.name) && Number.isSafeInteger(id) && id > 0) ids.add(id);
  }
  return [...ids];
};
