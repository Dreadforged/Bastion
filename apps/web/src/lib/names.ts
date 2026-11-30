import type { schemas } from "@bastion/shared";
import type { ChatState } from "./store.js";

/** Short stand-in for someone who has not chosen a name. */
export function shortId(userId: string): string {
  return userId.slice(-6).toLowerCase();
}

/**
 * What to call someone. In a server: their nickname there, else their display name, else their username.
 * Elsewhere (DMs, calls): display name, else username. Everyone falls back to a short id.
 */
export function nameFor(state: { profiles: Record<string, schemas.Profile>; chat: ChatState }, userId: string, serverId?: string | null): string {
  const nick = serverId ? state.chat.servers[serverId]?.members[userId]?.nick : null;
  const profile = state.profiles[userId];
  return nick || profile?.displayName || profile?.username || shortId(userId);
}

/** The ids worth looking names up for: members of this server, message authors, DM peers. */
export function idsToName(state: { chat: ChatState; dms: Record<string, { peerId: string }> }, serverId: string | null): string[] {
  const ids = new Set<string>();
  if (state.chat.userId) ids.add(state.chat.userId);
  const server = serverId ? state.chat.servers[serverId] : undefined;
  if (server) {
    for (const id of Object.keys(server.members)) ids.add(id);
    for (const ch of Object.keys(server.channels)) for (const m of state.chat.messages[ch] ?? []) ids.add(m.authorId);
  }
  for (const dm of Object.values(state.dms)) if (dm.peerId) ids.add(dm.peerId);
  return [...ids];
}
