import { schemas } from "@bastion/shared";
import { HttpError } from "../http.js";

interface Row {
  user_id: string;
  username: string;
  display_name: string | null;
}

const toProfile = (r: Row): schemas.Profile => ({ username: r.username, displayName: r.display_name });

export async function getProfile(db: D1Database, userId: string): Promise<schemas.Profile | null> {
  const row = await db.prepare("SELECT user_id, username, display_name FROM profiles WHERE user_id = ?").bind(userId).first<Row>();
  return row ? toProfile(row) : null;
}

/**
 * Set a username and/or display name. The first save must include a username, since a profile
 * without one makes no sense. A taken username answers 409 `username_taken`.
 */
export async function updateProfile(db: D1Database, userId: string, change: schemas.UpdateProfileRequest, now: number): Promise<schemas.Profile> {
  const current = await getProfile(db, userId);
  const username = change.username ?? current?.username;
  if (!username) throw new HttpError(400, "username_required");
  const displayName = change.displayName === undefined ? (current?.displayName ?? null) : change.displayName;
  try {
    await db
      .prepare(
        `INSERT INTO profiles (user_id, username, display_name, updated_at) VALUES (?1, ?2, ?3, ?4)
         ON CONFLICT (user_id) DO UPDATE SET username = ?2, display_name = ?3, updated_at = ?4`,
      )
      .bind(userId, username, displayName, now)
      .run();
  } catch (err) {
    if (err instanceof Error && /unique/i.test(err.message)) throw new HttpError(409, "username_taken");
    throw err;
  }
  return { username, displayName };
}

/**
 * Names for people the caller already knows the ids of. Ids only reach you through a server or
 * conversation you share, and cannot be guessed, so this does not let anyone browse accounts.
 */
export async function lookupProfiles(db: D1Database, userIds: readonly string[]): Promise<Record<string, schemas.Profile>> {
  const ids = [...new Set(userIds)];
  const out: Record<string, schemas.Profile> = {};
  if (ids.length === 0) return out;
  const { results } = await db
    .prepare(`SELECT user_id, username, display_name FROM profiles WHERE user_id IN (${ids.map(() => "?").join(",")})`)
    .bind(...ids)
    .all<Row>();
  for (const r of results) out[r.user_id] = toProfile(r);
  return out;
}
