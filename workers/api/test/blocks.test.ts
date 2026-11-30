import { newId } from "@bastion/shared";
import type { Conversation, UserSession } from "@bastion/durable";
import { beforeEach, describe, expect, it } from "vitest";
import { handleAccount } from "../src/account/routes.js";
import { hashToken, newToken } from "../src/auth/crypto.js";
import { handleConversations } from "../src/conversations/routes.js";
import { createTestD1 } from "./d1.js";

let db: D1Database;
const now = 1_700_000_000_000;
beforeEach(() => {
  db = createTestD1();
});

const sessions = { idFromName: (n: string) => n, get: () => ({ listServerIds: async () => [], setStatus: async () => {} }) } as unknown as DurableObjectNamespace<UserSession>;
// A refused DM never reaches the conversation object.
const conversations = {
  idFromName: (n: string) => n,
  get: () => {
    throw new Error("conversation object should not be reached");
  },
} as unknown as DurableObjectNamespace<Conversation>;

async function signedIn() {
  const userId = newId();
  const deviceId = newId();
  const token = newToken();
  await db.prepare("INSERT INTO users (id, email, recovery_hash, created_at) VALUES (?, ?, 'hash', ?)").bind(userId, `${userId.toLowerCase()}@test`, now).run();
  await db.prepare("INSERT INTO devices (id, user_id, name, credential_id, public_key, created_at) VALUES (?, ?, 'Laptop', ?, 'pk', ?)").bind(deviceId, userId, `cred-${deviceId}`, now).run();
  await db
    .prepare(
      `INSERT INTO sessions (id, user_id, device_id, access_hash, access_expires_at, refresh_hash, refresh_expires_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(newId(), userId, deviceId, await hashToken(token), now + 3_600_000, await hashToken(newToken()), now + 86_400_000, now)
    .run();
  return { userId, token };
}

async function account(method: string, path: string, as: { token: string } | null) {
  const res = await handleAccount(new Request(`https://api.test${path}`, { method, headers: as ? { authorization: `Bearer ${as.token}` } : {} }), { db, sessions, now: () => now });
  const text = await res!.text();
  return { status: res!.status, body: text ? JSON.parse(text) : null };
}

let n = 0;
async function createDm(as: { token: string }, peerId: string) {
  const res = await handleConversations(
    new Request("https://api.test/conversations", {
      method: "POST",
      headers: { authorization: `Bearer ${as.token}`, "idempotency-key": `block-key-${++n}-abcdefgh` },
      body: JSON.stringify({ kind: "dm", userId: peerId }),
    }),
    { db, conversations, now: () => now },
  );
  return { status: res!.status, body: (await res!.json()) as { error?: string } };
}

describe("blocking", () => {
  it("lists, adds, repeats and removes blocks, and needs sign-in", async () => {
    const me = await signedIn();
    const them = await signedIn();
    expect(await account("GET", "/account/blocks", me)).toEqual({ status: 200, body: [] });
    expect((await account("PUT", `/account/blocks/${them.userId}`, me)).status).toBe(204);
    expect((await account("PUT", `/account/blocks/${them.userId}`, me)).status).toBe(204);
    expect((await account("GET", "/account/blocks", me)).body).toEqual([{ userId: them.userId, createdAt: now }]);
    // The blocked person's own list is untouched.
    expect((await account("GET", "/account/blocks", them)).body).toEqual([]);
    expect((await account("DELETE", `/account/blocks/${them.userId}`, me)).status).toBe(204);
    expect((await account("GET", "/account/blocks", me)).body).toEqual([]);
    expect((await account("GET", "/account/blocks", null)).status).toBe(401);
  });

  it("refuses blocking yourself, a made-up id, or a malformed one", async () => {
    const me = await signedIn();
    expect(await account("PUT", `/account/blocks/${me.userId}`, me)).toEqual({ status: 400, body: { error: "cannot_block_self" } });
    expect((await account("PUT", `/account/blocks/${newId()}`, me)).status).toBe(404);
    expect((await account("PUT", "/account/blocks/not-an-id", me)).status).toBe(400);
  });

  it("stops new DMs in both directions with the same answer as a closed inbox", async () => {
    const me = await signedIn();
    const them = await signedIn();
    await account("PUT", `/account/blocks/${them.userId}`, me);
    expect(await createDm(them, me.userId)).toEqual({ status: 403, body: { error: "cannot_message_user" } });
    expect(await createDm(me, them.userId)).toEqual({ status: 403, body: { error: "cannot_message_user" } });
  });

  it("declines a pending message request from the person you block", async () => {
    const me = await signedIn();
    const them = await signedIn();
    const [a, b] = [me.userId, them.userId].sort();
    await db
      .prepare("INSERT INTO dm_pairs (user_a, user_b, conversation_id, status, requested_by) VALUES (?, ?, 'c1', 'request', ?)")
      .bind(a, b, them.userId)
      .run();
    await account("PUT", `/account/blocks/${them.userId}`, me);
    const row = await db.prepare("SELECT status FROM dm_pairs WHERE conversation_id = 'c1'").first<{ status: string }>();
    expect(row?.status).toBe("declined");
  });

  it("is in the account export and goes when the account does", async () => {
    const me = await signedIn();
    const them = await signedIn();
    await account("PUT", `/account/blocks/${them.userId}`, me);
    expect((await account("GET", "/account/export", me)).body.blocks).toEqual([them.userId]);
    await db.prepare("DELETE FROM users WHERE id = ?").bind(me.userId).run();
    expect((await db.prepare("SELECT COUNT(*) AS n FROM blocks").first<{ n: number }>())?.n).toBe(0);
  });
});
