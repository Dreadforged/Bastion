import { newId, schemas } from "@bastion/shared";
import { AuthError } from "../auth/errors.js";
import { json } from "../auth/routes.js";
import { authenticate } from "../auth/sessions.js";
import { body, HttpError, id } from "../http.js";

const { TRANSFER_LIMITS } = schemas;

export interface TransferRouteDeps {
  db: D1Database;
  now: () => number;
  userLimit?: RateLimit | undefined;
}

interface Row {
  id: string;
  user_id: string;
  new_device_id: string;
  commitment: string;
  old_device_id: string | null;
  old_public: string | null;
  new_public: string | null;
  ciphertext: string | null;
  expires_at: number;
}

function view(row: Row, withCiphertext: boolean): schemas.Transfer {
  return {
    id: row.id,
    newDeviceId: row.new_device_id,
    commitment: row.commitment,
    oldPublicKey: row.old_public,
    newPublicKey: row.new_public,
    ready: row.ciphertext !== null,
    expiresAt: row.expires_at,
    ...(withCiphertext && row.ciphertext !== null ? { ciphertext: row.ciphertext } : {}),
  };
}

/** Delete expired transfers, so nothing outlives its few minutes. */
export async function cleanupTransfers(db: D1Database, now: number): Promise<void> {
  await db.prepare("DELETE FROM device_transfers WHERE expires_at <= ?").bind(now).run();
}

async function find(deps: TransferRouteDeps, userId: string, transferId: string): Promise<Row> {
  const row = await deps.db.prepare("SELECT * FROM device_transfers WHERE id = ? AND user_id = ? AND expires_at > ?").bind(transferId, userId, deps.now()).first<Row>();
  if (!row) throw new HttpError(404, "not_found");
  return row;
}

/**
 * Routes under /transfers (see schemas/transfers.ts for the whole exchange).
 * Only the person's own devices can see or touch a transfer. The server never
 * sees a key it could decrypt with, and holds the encrypted history only until
 * the new device has taken it or the transfer expires.
 */
export async function handleTransfers(request: Request, deps: TransferRouteDeps): Promise<Response | null> {
  const { pathname } = new URL(request.url);
  const parts = pathname.split("/").slice(1);
  if (parts[0] !== "transfers") return null;
  const m = request.method;

  try {
    const principal = await authenticate(deps.db, request, deps.now());
    if (deps.userLimit) {
      const { success } = await deps.userLimit.limit({ key: principal.userId });
      if (!success) throw new HttpError(429, "rate_limited");
    }
    const { userId, deviceId } = principal;
    const now = deps.now();
    // Reads are polled often, so only writes pay for the sweep; reads just ignore expired rows.
    if (m !== "GET") await cleanupTransfers(deps.db, now);

    if (parts.length === 1 && m === "POST") {
      const { commitment } = await body(request, schemas.StartTransferRequest);
      // One open request per device: starting again replaces it.
      await deps.db.prepare("DELETE FROM device_transfers WHERE new_device_id = ?").bind(deviceId).run();
      const row: Row = { id: newId(), user_id: userId, new_device_id: deviceId, commitment, old_device_id: null, old_public: null, new_public: null, ciphertext: null, expires_at: now + TRANSFER_LIMITS.ttlMs };
      await deps.db
        .prepare("INSERT INTO device_transfers (id, user_id, new_device_id, commitment, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)")
        .bind(row.id, userId, deviceId, commitment, now, row.expires_at)
        .run();
      return json(view(row, false), 201);
    }

    if (parts.length === 1 && m === "GET") {
      // What other devices are asking for, so this one can offer.
      const { results } = await deps.db
        .prepare("SELECT * FROM device_transfers WHERE user_id = ? AND new_device_id <> ? AND ciphertext IS NULL AND expires_at > ? ORDER BY created_at")
        .bind(userId, deviceId, now)
        .all<Row>();
      return json(results.map((r) => view(r, false)));
    }

    if (parts.length >= 2) {
      const row = await find(deps, userId, id(parts[1]));
      const isNew = row.new_device_id === deviceId;
      if (parts.length === 2 && m === "GET") return json(view(row, isNew));
      if (parts.length === 2 && m === "DELETE") {
        if (!isNew && row.old_device_id !== deviceId) throw new HttpError(403, "forbidden");
        await deps.db.prepare("DELETE FROM device_transfers WHERE id = ?").bind(row.id).run();
        return json(null, 204);
      }
      if (parts.length === 3 && m === "POST") {
        if (parts[2] === "accept") {
          const { publicKey } = await body(request, schemas.TransferKeyRequest);
          if (isNew) throw new HttpError(403, "forbidden");
          const done = await deps.db
            .prepare("UPDATE device_transfers SET old_device_id = ?, old_public = ? WHERE id = ? AND old_device_id IS NULL")
            .bind(deviceId, publicKey, row.id)
            .run();
          if (done.meta.changes !== 1) throw new HttpError(409, "already_accepted");
          return json(view((await find(deps, userId, row.id)), false));
        }
        if (parts[2] === "reveal") {
          const { publicKey } = await body(request, schemas.TransferKeyRequest);
          if (!isNew) throw new HttpError(403, "forbidden");
          // The new device may show its key only after the old one has chosen its own.
          const done = await deps.db
            .prepare("UPDATE device_transfers SET new_public = ? WHERE id = ? AND old_public IS NOT NULL AND new_public IS NULL")
            .bind(publicKey, row.id)
            .run();
          if (done.meta.changes !== 1) throw new HttpError(409, "wrong_step");
          return json(view((await find(deps, userId, row.id)), false));
        }
        if (parts[2] === "offer") {
          const { ciphertext } = await body(request, schemas.OfferTransferRequest, TRANSFER_LIMITS.maxOfferBodyBytes);
          if (row.old_device_id !== deviceId) throw new HttpError(403, "forbidden");
          const done = await deps.db
            .prepare("UPDATE device_transfers SET ciphertext = ? WHERE id = ? AND new_public IS NOT NULL AND ciphertext IS NULL")
            .bind(ciphertext, row.id)
            .run();
          if (done.meta.changes !== 1) throw new HttpError(409, "wrong_step");
          return json(null, 204);
        }
      }
    }
    return json({ error: "not_found" }, 404);
  } catch (err) {
    if (err instanceof HttpError || err instanceof AuthError) return json({ error: err.code }, err.status);
    throw err;
  }
}
