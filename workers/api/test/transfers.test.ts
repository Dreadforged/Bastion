import { newId } from "@bastion/shared";
import { beforeEach, describe, expect, it } from "vitest";
import { hashToken, newToken } from "../src/auth/crypto.js";
import { cleanupTransfers, handleTransfers } from "../src/transfers/routes.js";
import { createTestD1 } from "./d1.js";

let db: D1Database;
let now: number;

beforeEach(() => {
  db = createTestD1();
  now = Date.UTC(2026, 10, 21, 12);
});

interface Session {
  userId: string;
  deviceId: string;
  token: string;
}

async function user(): Promise<string> {
  const userId = newId();
  await db.prepare("INSERT INTO users (id, email, recovery_hash, created_at) VALUES (?, ?, 'hash', ?)").bind(userId, `${userId.toLowerCase()}@test`, now).run();
  return userId;
}

async function device(userId: string): Promise<Session> {
  const deviceId = newId();
  const token = newToken();
  await db
    .prepare("INSERT INTO devices (id, user_id, name, credential_id, public_key, created_at) VALUES (?, ?, 'Device', ?, 'pk', ?)")
    .bind(deviceId, userId, `cred-${deviceId}`, now)
    .run();
  await db
    .prepare(
      `INSERT INTO sessions (id, user_id, device_id, access_hash, access_expires_at, refresh_hash, refresh_expires_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(newId(), userId, deviceId, await hashToken(token), now + 86_400_000, await hashToken(newToken()), now + 86_400_000, now)
    .run();
  return { userId, deviceId, token };
}

async function call(method: string, path: string, as: Session | null, payload?: unknown) {
  const request = new Request(`https://api.test${path}`, {
    method,
    headers: as ? { authorization: `Bearer ${as.token}` } : {},
    ...(payload === undefined ? {} : { body: JSON.stringify(payload) }),
  });
  const res = await handleTransfers(request, { db, now: () => now });
  if (!res) throw new Error("unrouted");
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

const KEY = "QUJDREVGR0g=";

async function setup() {
  const u = await user();
  const oldDevice = await device(u);
  const newDevice = await device(u);
  return { u, oldDevice, newDevice };
}

describe("history transfers", () => {
  it("runs the whole exchange and deletes the row when the new device is done", async () => {
    const { oldDevice, newDevice } = await setup();
    const started = await call("POST", "/transfers", newDevice, { commitment: "Y29tbWl0" });
    expect(started.status).toBe(201);
    const tid = started.body.id as string;

    // The old device sees it, the new one does not see its own request in the list.
    const list = await call("GET", "/transfers", oldDevice);
    expect(list.body.map((t: { id: string }) => t.id)).toEqual([tid]);
    expect((await call("GET", "/transfers", newDevice)).body).toEqual([]);

    expect((await call("POST", `/transfers/${tid}/accept`, oldDevice, { publicKey: KEY })).body).toMatchObject({ oldPublicKey: KEY, newPublicKey: null });
    expect((await call("POST", `/transfers/${tid}/reveal`, newDevice, { publicKey: "bmV3a2V5" })).body).toMatchObject({ newPublicKey: "bmV3a2V5" });
    expect((await call("POST", `/transfers/${tid}/offer`, oldDevice, { ciphertext: "c2VjcmV0" })).status).toBe(204);

    const fetched = await call("GET", `/transfers/${tid}`, newDevice);
    expect(fetched.body).toMatchObject({ ready: true, ciphertext: "c2VjcmV0" });
    // The old device is told it is ready but is not handed the ciphertext back.
    expect((await call("GET", `/transfers/${tid}`, oldDevice)).body.ciphertext).toBeUndefined();

    expect((await call("DELETE", `/transfers/${tid}`, newDevice)).status).toBe(204);
    expect((await call("GET", `/transfers/${tid}`, newDevice)).status).toBe(404);
    const rows = await db.prepare("SELECT COUNT(*) AS n FROM device_transfers").first<{ n: number }>();
    expect(rows!.n).toBe(0);
  });

  it("keeps the steps in order", async () => {
    const { oldDevice, newDevice } = await setup();
    const tid = (await call("POST", "/transfers", newDevice, { commitment: "Y29tbWl0" })).body.id as string;
    // Reveal before the old device chose its key: refused, so a key cannot be chosen after seeing the other.
    expect((await call("POST", `/transfers/${tid}/reveal`, newDevice, { publicKey: KEY })).status).toBe(409);
    // Offer before the reveal: refused.
    await call("POST", `/transfers/${tid}/accept`, oldDevice, { publicKey: KEY });
    expect((await call("POST", `/transfers/${tid}/offer`, oldDevice, { ciphertext: "YWJj" })).status).toBe(409);
    // A second accept does not replace the first.
    const other = await device(oldDevice.userId);
    expect((await call("POST", `/transfers/${tid}/accept`, other, { publicKey: "b3RoZXI=" })).status).toBe(409);
  });

  it("keeps each side to its own steps", async () => {
    const { oldDevice, newDevice } = await setup();
    const tid = (await call("POST", "/transfers", newDevice, { commitment: "Y29tbWl0" })).body.id as string;
    expect((await call("POST", `/transfers/${tid}/accept`, newDevice, { publicKey: KEY })).status).toBe(403);
    await call("POST", `/transfers/${tid}/accept`, oldDevice, { publicKey: KEY });
    expect((await call("POST", `/transfers/${tid}/reveal`, oldDevice, { publicKey: KEY })).status).toBe(403);
    await call("POST", `/transfers/${tid}/reveal`, newDevice, { publicKey: KEY });
    expect((await call("POST", `/transfers/${tid}/offer`, newDevice, { ciphertext: "YWJj" })).status).toBe(403);
    // A device that did not accept cannot offer or cancel.
    const bystander = await device(oldDevice.userId);
    expect((await call("POST", `/transfers/${tid}/offer`, bystander, { ciphertext: "YWJj" })).status).toBe(403);
    expect((await call("DELETE", `/transfers/${tid}`, bystander)).status).toBe(403);
  });

  it("never shows a transfer to another person", async () => {
    const { newDevice } = await setup();
    const tid = (await call("POST", "/transfers", newDevice, { commitment: "Y29tbWl0" })).body.id as string;
    const stranger = await device(await user());
    expect((await call("GET", `/transfers/${tid}`, stranger)).status).toBe(404);
    expect((await call("GET", "/transfers", stranger)).body).toEqual([]);
    expect((await call("POST", `/transfers/${tid}/accept`, stranger, { publicKey: KEY })).status).toBe(404);
    expect((await call("DELETE", `/transfers/${tid}`, stranger)).status).toBe(404);
  });

  it("starting again replaces the device's earlier request", async () => {
    const { oldDevice, newDevice } = await setup();
    const first = (await call("POST", "/transfers", newDevice, { commitment: "YQ==" })).body.id as string;
    const second = (await call("POST", "/transfers", newDevice, { commitment: "Yg==" })).body.id as string;
    expect((await call("GET", `/transfers/${first}`, newDevice)).status).toBe(404);
    expect((await call("GET", "/transfers", oldDevice)).body.map((t: { id: string }) => t.id)).toEqual([second]);
  });

  it("expires after 15 minutes and is deleted", async () => {
    const { oldDevice, newDevice } = await setup();
    const tid = (await call("POST", "/transfers", newDevice, { commitment: "Y29tbWl0" })).body.id as string;
    now += 15 * 60 * 1000;
    expect((await call("GET", `/transfers/${tid}`, newDevice)).status).toBe(404);
    expect((await call("GET", "/transfers", oldDevice)).body).toEqual([]);
    // The next write sweeps the row away.
    await call("POST", "/transfers", oldDevice, { commitment: "YQ==" });
    expect((await db.prepare("SELECT COUNT(*) AS n FROM device_transfers WHERE id = ?").bind(tid).first<{ n: number }>())!.n).toBe(0);
  });

  it("the scheduled cleanup removes expired rows", async () => {
    const { newDevice } = await setup();
    await call("POST", "/transfers", newDevice, { commitment: "Y29tbWl0" });
    await cleanupTransfers(db, now + 16 * 60 * 1000);
    expect((await db.prepare("SELECT COUNT(*) AS n FROM device_transfers").first<{ n: number }>())!.n).toBe(0);
  });

  it("rejects bad input and unauthenticated calls", async () => {
    const { newDevice } = await setup();
    expect((await call("POST", "/transfers", null, { commitment: "Y29tbWl0" })).status).toBe(401);
    expect((await call("POST", "/transfers", newDevice, { commitment: "not base64!" })).status).toBe(400);
    expect((await call("POST", "/transfers", newDevice, {})).status).toBe(400);
    expect((await call("GET", "/transfers/not-an-id", newDevice)).status).toBe(404);
  });

  it("is removed with the device", async () => {
    const { newDevice } = await setup();
    await call("POST", "/transfers", newDevice, { commitment: "Y29tbWl0" });
    await db.prepare("DELETE FROM devices WHERE id = ?").bind(newDevice.deviceId).run();
    expect((await db.prepare("SELECT COUNT(*) AS n FROM device_transfers").first<{ n: number }>())!.n).toBe(0);
  });
});
