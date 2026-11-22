import type { schemas } from "@bastion/shared";
import { fromB64, toB64, type DecryptedMessage, type E2ee } from "./e2ee.js";
import type { Api } from "./http.js";

/**
 * Moving message history to a new device of the same person.
 *
 * Why this is safe to relay through the server:
 *  - The new device commits to its public key (a hash) before it sees the old
 *    device's key, and reveals it only after. A server in the middle can
 *    therefore not choose keys that make the short check code match on both
 *    screens, so the person comparing the code really does catch it.
 *  - The old device sends nothing until the person says the codes match.
 *  - The history is encrypted under a key only the two devices can compute and
 *    is deleted from the server as soon as the new device has it (or after 15
 *    minutes).
 *  - Group (MLS) state is never copied: it would clone the old device's keys.
 *    Only the readable messages move.
 */

const MAX_CIPHERTEXT_CHARS = 1_000_000;
const INFO = new TextEncoder().encode("bastion-history-transfer-v1");

const bytesToBuf = (b: Uint8Array): Uint8Array<ArrayBuffer> => new Uint8Array(b);

async function sha256(...parts: Uint8Array[]): Promise<Uint8Array> {
  const all = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    all.set(p, at);
    at += p.length;
  }
  return new Uint8Array(await crypto.subtle.digest("SHA-256", all));
}

export interface TransferKeys {
  privateKey: CryptoKey;
  publicKey: Uint8Array;
}

/** A fresh ECDH P-256 pair for one transfer. */
export async function newTransferKeys(): Promise<TransferKeys> {
  const pair = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, false, ["deriveBits"]);
  return { privateKey: pair.privateKey, publicKey: new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey)) };
}

export async function commitmentFor(publicKey: Uint8Array): Promise<string> {
  return toB64(await sha256(publicKey));
}

/** Six digits both people see, derived from both public keys. */
export async function checkCode(oldPublic: Uint8Array, newPublic: Uint8Array): Promise<string> {
  const h = await sha256(new TextEncoder().encode("bastion-check-code-v1"), oldPublic, newPublic);
  const n = ((h[0]! << 24) | (h[1]! << 16) | (h[2]! << 8) | h[3]!) >>> 0;
  const digits = String(n % 1_000_000).padStart(6, "0");
  return `${digits.slice(0, 3)} ${digits.slice(3)}`;
}

async function sessionKey(mine: TransferKeys, theirPublic: Uint8Array, oldPublic: Uint8Array, newPublic: Uint8Array): Promise<CryptoKey> {
  const theirs = await crypto.subtle.importKey("raw", bytesToBuf(theirPublic), { name: "ECDH", namedCurve: "P-256" }, false, []);
  const shared = await crypto.subtle.deriveBits({ name: "ECDH", public: theirs }, mine.privateKey, 256);
  const hkdf = await crypto.subtle.importKey("raw", shared, "HKDF", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt: bytesToBuf(await sha256(oldPublic, newPublic)), info: bytesToBuf(INFO) },
    hkdf,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

async function gzip(data: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([bytesToBuf(data)]).stream().pipeThrough(new CompressionStream("gzip"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

async function gunzip(data: Uint8Array, maxBytes: number): Promise<Uint8Array> {
  const reader = new Blob([bytesToBuf(data)]).stream().pipeThrough(new DecompressionStream("gzip")).getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > maxBytes) throw new Error("history_too_large");
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.length;
  }
  return out;
}

async function seal(key: CryptoKey, transferId: string, plain: Uint8Array): Promise<Uint8Array> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: new TextEncoder().encode(transferId) }, key, bytesToBuf(plain)));
  const out = new Uint8Array(12 + ct.length);
  out.set(iv, 0);
  out.set(ct, 12);
  return out;
}

async function unseal(key: CryptoKey, transferId: string, sealed: Uint8Array): Promise<Uint8Array> {
  if (sealed.length < 13) throw new Error("history_invalid");
  return new Uint8Array(
    await crypto.subtle.decrypt({ name: "AES-GCM", iv: bytesToBuf(sealed.slice(0, 12)), additionalData: new TextEncoder().encode(transferId) }, key, bytesToBuf(sealed.slice(12))),
  );
}

/**
 * Encrypt as much history as fits, newest first: if everything is too big the
 * oldest messages are left out. Returns base64.
 */
export async function sealHistory(
  key: CryptoKey,
  transferId: string,
  history: [string, DecryptedMessage[]][],
  maxChars = MAX_CIPHERTEXT_CHARS,
): Promise<string> {
  let current = history;
  for (;;) {
    const sealed = toB64(await seal(key, transferId, await gzip(new TextEncoder().encode(JSON.stringify(current)))));
    if (sealed.length <= maxChars) return sealed;
    // Drop the oldest quarter of what is left, across conversations.
    const all = current.flatMap(([id, list]) => list.map((m) => [id, m] as const)).sort((a, b) => a[1].createdAt - b[1].createdAt);
    if (all.length <= 1) throw new Error("history_too_large");
    const keep = all.slice(Math.ceil(all.length / 4));
    const byConv = new Map<string, DecryptedMessage[]>();
    for (const [id, m] of keep) byConv.set(id, [...(byConv.get(id) ?? []), m]);
    current = [...byConv];
  }
}

export async function openHistory(key: CryptoKey, transferId: string, sealed: string): Promise<unknown> {
  const plain = await gunzip(await unseal(key, transferId, fromB64(sealed)), 64 * 1024 * 1024);
  return JSON.parse(new TextDecoder().decode(plain));
}

// ---------------------------------------------------------------------------- the flow

export type TransferStep =
  /** New device: asked, waiting for the other device to accept. */
  | "waiting"
  /** Both: compare the code. On the old device the person must confirm. */
  | "verify"
  /** Old device is sending, or new device is receiving. */
  | "working"
  | "done"
  | "failed";

export interface TransferUi {
  id: string;
  role: "new" | "old";
  step: TransferStep;
  code: string | null;
  /** A stable code when step is failed. */
  problem: string | null;
}

export interface TransferRequest {
  id: string;
  newDeviceId: string;
}

export interface TransferOptions {
  api: Api;
  e2ee: () => E2ee | null;
  /** Called whenever what the screen shows changes. */
  onChange: (ui: TransferUi | null, requests: TransferRequest[]) => void;
  /** Conversations that gained messages after an import. */
  onImported: (conversationIds: string[]) => void;
  now?: () => number;
}

/** Drives one transfer at a time on this device, as the new or the old side. Call `tick` every few seconds while `active`. */
export class HistoryTransfer {
  private ui: TransferUi | null = null;
  private requests: TransferRequest[] = [];
  private keys: TransferKeys | null = null;
  /** The other side's public key, once checked. */
  private theirPublic: Uint8Array | null = null;
  private oldPublic: Uint8Array | null = null;
  private newPublic: Uint8Array | null = null;
  private busy = false;

  constructor(private readonly o: TransferOptions) {}

  get active(): boolean {
    return this.ui !== null && this.ui.step !== "done" && this.ui.step !== "failed";
  }

  private publish(patch: Partial<TransferUi> | null, requests = this.requests): void {
    this.ui = patch === null ? null : ({ ...this.ui, ...patch } as TransferUi);
    this.requests = requests;
    this.o.onChange(this.ui, this.requests);
  }

  private fail(problem: string): void {
    this.keys = null;
    this.publish({ step: "failed", problem });
  }

  /** Forget a finished or failed transfer so the screen goes back to normal. */
  dismiss(): void {
    if (this.active) return;
    this.reset();
    this.publish(null);
  }

  private reset(): void {
    this.keys = null;
    this.theirPublic = this.oldPublic = this.newPublic = null;
  }

  // ---- new device

  /** Ask this person's other devices for their history. */
  async start(): Promise<void> {
    if (this.active) return;
    this.reset();
    this.keys = await newTransferKeys();
    this.newPublic = this.keys.publicKey;
    const t = await this.o.api.post<schemas.Transfer>("/transfers", { commitment: await commitmentFor(this.keys.publicKey) });
    this.publish({ id: t.id, role: "new", step: "waiting", code: null, problem: null });
  }

  // ---- old device

  /** See whether another device is asking. Cheap; call every ~20 seconds. */
  async checkRequests(): Promise<void> {
    if (this.active) return;
    const list = await this.o.api.get<schemas.Transfer[]>("/transfers");
    // Only requests nobody has accepted yet are worth showing.
    const open = list.filter((t) => t.oldPublicKey === null).map((t) => ({ id: t.id, newDeviceId: t.newDeviceId }));
    if (open.length !== this.requests.length || open.some((r, i) => r.id !== this.requests[i]?.id)) this.publish(this.ui, open);
  }

  /** The person chose to help this request. */
  async accept(id: string): Promise<void> {
    if (this.active) return;
    this.reset();
    this.keys = await newTransferKeys();
    this.oldPublic = this.keys.publicKey;
    await this.o.api.post(`/transfers/${id}/accept`, { publicKey: toB64(this.keys.publicKey) });
    this.publish({ id, role: "old", step: "waiting", code: null, problem: null }, this.requests.filter((r) => r.id !== id));
  }

  /** Old device: the person says the codes match. Encrypts and uploads the history. */
  async confirm(): Promise<void> {
    const ui = this.ui;
    const e2ee = this.o.e2ee();
    if (!ui || ui.role !== "old" || ui.step !== "verify" || !this.keys || !this.oldPublic || !this.newPublic || !e2ee) return;
    this.publish({ step: "working" });
    try {
      const key = await sessionKey(this.keys, this.newPublic, this.oldPublic, this.newPublic);
      const sealed = await sealHistory(key, ui.id, e2ee.exportHistory());
      await this.o.api.post(`/transfers/${ui.id}/offer`, { ciphertext: sealed });
      this.reset();
      this.publish({ step: "done" });
    } catch (err) {
      this.fail(err instanceof Error && err.message === "history_too_large" ? "history_too_large" : "could_not_send_history");
    }
  }

  /** The person said the codes do not match, or changed their mind. */
  async cancel(): Promise<void> {
    const ui = this.ui;
    if (!ui) return;
    this.reset();
    this.publish(null);
    await this.o.api.delete(`/transfers/${ui.id}`).catch(() => undefined);
  }

  // ---- both

  /** Move the active transfer forward. Safe to call often; overlapping calls are skipped. */
  async tick(): Promise<void> {
    const ui = this.ui;
    if (!ui || !this.active || this.busy) return;
    this.busy = true;
    try {
      const t = await this.o.api.get<schemas.Transfer>(`/transfers/${ui.id}`);
      if (ui.role === "new") await this.tickNew(ui, t);
      else await this.tickOld(ui, t);
    } catch (err) {
      const status = (err as { status?: number }).status;
      // Gone: expired, or the other device cancelled.
      if (status === 404) this.fail("transfer_ended");
    } finally {
      this.busy = false;
    }
  }

  private async tickNew(ui: TransferUi, t: schemas.Transfer): Promise<void> {
    if (!this.keys || !this.newPublic) return;
    if (ui.step === "waiting" && t.oldPublicKey) {
      // Now that the old device has chosen its key, show ours.
      await this.o.api.post(`/transfers/${ui.id}/reveal`, { publicKey: toB64(this.newPublic) });
      this.oldPublic = fromB64(t.oldPublicKey);
      this.theirPublic = this.oldPublic;
      this.publish({ step: "verify", code: await checkCode(this.oldPublic, this.newPublic) });
    }
    if (ui.step === "verify" && t.ready && t.ciphertext && this.oldPublic) {
      this.publish({ step: "working" });
      try {
        const key = await sessionKey(this.keys, this.oldPublic, this.oldPublic, this.newPublic);
        const history = await openHistory(key, ui.id, t.ciphertext);
        const e2ee = this.o.e2ee();
        if (!e2ee) throw new Error("not_ready");
        const changed = await e2ee.importHistory(history);
        await this.o.api.delete(`/transfers/${ui.id}`).catch(() => undefined);
        this.reset();
        this.publish({ step: "done" });
        this.o.onImported(changed);
      } catch {
        // Wrong key, damaged data or a bad shape: nothing is imported.
        await this.o.api.delete(`/transfers/${ui.id}`).catch(() => undefined);
        this.fail("could_not_read_history");
      }
    }
  }

  private async tickOld(ui: TransferUi, t: schemas.Transfer): Promise<void> {
    if (ui.step === "waiting" && t.newPublicKey && this.oldPublic) {
      const theirs = fromB64(t.newPublicKey);
      // The key must be the one the new device committed to before it saw ours.
      if ((await commitmentFor(theirs)) !== t.commitment) {
        await this.o.api.delete(`/transfers/${ui.id}`).catch(() => undefined);
        this.fail("keys_do_not_match");
        return;
      }
      this.newPublic = theirs;
      this.publish({ step: "verify", code: await checkCode(this.oldPublic, theirs) });
    }
  }
}
