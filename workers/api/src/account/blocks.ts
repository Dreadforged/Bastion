import { schemas } from "@bastion/shared";
import { HttpError } from "../http.js";

export async function listBlocks(db: D1Database, userId: string): Promise<schemas.BlockedUser[]> {
  const { results } = await db
    .prepare("SELECT blocked_id, created_at FROM blocks WHERE blocker_id = ? ORDER BY created_at DESC LIMIT ?")
    .bind(userId, schemas.BLOCK_LIMIT)
    .all<{ blocked_id: string; created_at: number }>();
  return results.map((r) => ({ userId: r.blocked_id, createdAt: r.created_at }));
}

/** Whether `blocker` has blocked `blocked`. */
export async function hasBlocked(db: D1Database, blocker: string, blocked: string): Promise<boolean> {
  return (await db.prepare("SELECT 1 AS x FROM blocks WHERE blocker_id = ? AND blocked_id = ?").bind(blocker, blocked).first()) !== null;
}

/** Either person has blocked the other. */
export async function blockedEitherWay(db: D1Database, a: string, b: string): Promise<boolean> {
  return (await hasBlocked(db, a, b)) || (await hasBlocked(db, b, a));
}

/**
 * Block someone. Repeating it changes nothing. A message request between the two is declined, so
 * it stops without telling the other person anything they could tell apart from a refusal.
 */
export async function addBlock(db: D1Database, userId: string, targetId: string, now: number): Promise<void> {
  if (targetId === userId) throw new HttpError(400, "cannot_block_self");
  const exists = await db.prepare("SELECT 1 AS x FROM users WHERE id = ?").bind(targetId).first();
  if (!exists) throw new HttpError(404, "unknown_user");
  const count = await db.prepare("SELECT COUNT(*) AS n FROM blocks WHERE blocker_id = ?").bind(userId).first<{ n: number }>();
  if ((count?.n ?? 0) >= schemas.BLOCK_LIMIT && !(await hasBlocked(db, userId, targetId))) throw new HttpError(409, "too_many_blocks");
  const [a, b] = [userId, targetId].sort() as [string, string];
  await db.batch([
    db.prepare("INSERT OR IGNORE INTO blocks (blocker_id, blocked_id, created_at) VALUES (?, ?, ?)").bind(userId, targetId, now),
    db.prepare("UPDATE dm_pairs SET status = 'declined' WHERE user_a = ? AND user_b = ? AND status = 'request'").bind(a, b),
  ]);
}

export async function removeBlock(db: D1Database, userId: string, targetId: string): Promise<void> {
  await db.prepare("DELETE FROM blocks WHERE blocker_id = ? AND blocked_id = ?").bind(userId, targetId).run();
}
