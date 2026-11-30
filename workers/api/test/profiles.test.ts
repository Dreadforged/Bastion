import { newId, schemas } from "@bastion/shared";
import type { UserSession } from "@bastion/durable";
import { beforeEach, describe, expect, it } from "vitest";
import { handleAccount } from "../src/account/routes.js";
import { hashToken, newToken } from "../src/auth/crypto.js";
import { createTestD1 } from "./d1.js";

let db: D1Database;
let now = 1_700_000_000_000;

beforeEach(() => {
  db = createTestD1();
  now = 1_700_000_000_000;
});

const sessions = {
  idFromName: (name: string) => name,
  get: () => ({ listServerIds: async () => [], setStatus: async () => {} }),
} as unknown as DurableObjectNamespace<UserSession>;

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

async function call(method: string, path: string, as: { token: string } | null, body?: unknown) {
  const request = new Request(`https://api.test${path}`, {
    method,
    headers: as ? { authorization: `Bearer ${as.token}` } : {},
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const res = await handleAccount(request, { db, sessions, now: () => now });
  const text = await res!.text();
  return { status: res!.status, body: text ? JSON.parse(text) : null };
}

describe("profiles", () => {
  it("has none to begin with, and needs sign-in", async () => {
    const me = await signedIn();
    expect(await call("GET", "/account/profile", me)).toEqual({ status: 200, body: { profile: null } });
    expect((await call("GET", "/account/profile", null)).status).toBe(401);
  });

  it("saves a username in lowercase, with an optional display name that can be cleared", async () => {
    const me = await signedIn();
    expect(await call("PUT", "/account/profile", me, { username: "  Ada.Lovelace ", displayName: "Ada L" })).toEqual({
      status: 200,
      body: { username: "ada.lovelace", displayName: "Ada L" },
    });
    // Changing only the display name keeps the username.
    expect((await call("PUT", "/account/profile", me, { displayName: "Countess" })).body).toEqual({ username: "ada.lovelace", displayName: "Countess" });
    expect((await call("PUT", "/account/profile", me, { displayName: null })).body).toEqual({ username: "ada.lovelace", displayName: null });
    expect((await call("GET", "/account/profile", me)).body).toEqual({ profile: { username: "ada.lovelace", displayName: null } });
  });

  it("asks for a username on the first save", async () => {
    const me = await signedIn();
    expect(await call("PUT", "/account/profile", me, { displayName: "Just a name" })).toEqual({ status: 400, body: { error: "username_required" } });
  });

  it("refuses a taken username in any letter case, but lets you keep your own", async () => {
    const a = await signedIn();
    const b = await signedIn();
    await call("PUT", "/account/profile", a, { username: "hopper" });
    expect(await call("PUT", "/account/profile", b, { username: "HOPPER" })).toEqual({ status: 409, body: { error: "username_taken" } });
    expect((await call("PUT", "/account/profile", a, { username: "Hopper", displayName: "Grace" })).status).toBe(200);
  });

  it("rejects names that are badly formed, reserved or sneaky", async () => {
    const me = await signedIn();
    for (const username of ["ab", "x".repeat(33), "has space", "bad-dash", ".lead", "trail.", "dou..ble", "Admin", "bastion", "émile"]) {
      expect((await call("PUT", "/account/profile", me, { username })).status, username).toBe(400);
    }
    for (const displayName of ["", "   ", "line\nbreak", "x".repeat(33), "flip‮text"]) {
      expect((await call("PUT", "/account/profile", me, { username: "fine_name", displayName })).status, JSON.stringify(displayName)).toBe(400);
    }
  });

  it("limits how often names change", async () => {
    const me = await signedIn();
    for (let i = 0; i < 10; i++) expect((await call("PUT", "/account/profile", me, { username: `name_${i}` })).status).toBe(200);
    expect((await call("PUT", "/account/profile", me, { username: "one_more" })).status).toBe(429);
  });

  it("looks up names by id only, leaving out people with no profile", async () => {
    const a = await signedIn();
    const b = await signedIn();
    const c = await signedIn();
    await call("PUT", "/account/profile", b, { username: "bee", displayName: "B" });
    const found = await call("POST", "/account/profiles/lookup", a, { userIds: [b.userId, c.userId, newId()] });
    expect(found.body).toEqual({ profiles: { [b.userId]: { username: "bee", displayName: "B" } } });
    expect((await call("POST", "/account/profiles/lookup", a, { userIds: [] })).status).toBe(400);
    expect((await call("POST", "/account/profiles/lookup", a, { userIds: Array.from({ length: schemas.LOOKUP_LIMIT + 1 }, () => newId()) })).status).toBe(400);
    expect((await call("POST", "/account/profiles/lookup", null, { userIds: [b.userId] })).status).toBe(401);
  });

  it("is part of the account export", async () => {
    const me = await signedIn();
    await call("PUT", "/account/profile", me, { username: "exported" });
    const res = await call("GET", "/account/export", me);
    expect(res.body.profile).toEqual({ username: "exported", displayName: null });
  });
});
