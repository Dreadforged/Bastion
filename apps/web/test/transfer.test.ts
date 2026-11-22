import { describe, expect, it } from "vitest";
import { E2ee, type DecryptedMessage } from "../src/lib/e2ee.js";
import { ApiError, type Api } from "../src/lib/http.js";
import { HistoryTransfer, checkCode, commitmentFor, newTransferKeys, openHistory, sealHistory, type TransferUi } from "../src/lib/transfer.js";

const msg = (seq: number, text: string): DecryptedMessage => ({ seq, senderId: "u1", senderDeviceId: "d1", createdAt: 1000 + seq, payload: { text } as DecryptedMessage["payload"] });

/** Mirrors the server's rules closely enough to drive both devices. `tamper` lets a test play a hostile server. */
class FakeServer {
  row: { id: string; newDeviceId: string; commitment: string; oldDeviceId: string | null; oldPublicKey: string | null; newPublicKey: string | null; ciphertext: string | null } | null = null;
  tamper: { newPublicKey?: string; ciphertext?: (c: string) => string } = {};
  deletes = 0;

  api(deviceId: string): Api {
    const view = (forNew: boolean) => {
      const r = this.row!;
      return {
        id: r.id,
        newDeviceId: r.newDeviceId,
        commitment: r.commitment,
        oldPublicKey: r.oldPublicKey,
        newPublicKey: this.tamper.newPublicKey && r.newPublicKey ? this.tamper.newPublicKey : r.newPublicKey,
        ready: r.ciphertext !== null,
        expiresAt: 1,
        ...(forNew && r.ciphertext !== null ? { ciphertext: this.tamper.ciphertext ? this.tamper.ciphertext(r.ciphertext) : r.ciphertext } : {}),
      };
    };
    return {
      get: async (path: string) => {
        if (path === "/transfers") return this.row && this.row.newDeviceId !== deviceId && this.row.ciphertext === null ? [view(false)] : [];
        if (!this.row) throw new ApiError(404, "not_found");
        return view(this.row.newDeviceId === deviceId);
      },
      post: async (path: string, body: Record<string, string>) => {
        if (path === "/transfers") {
          this.row = { id: "T1", newDeviceId: deviceId, commitment: body.commitment!, oldDeviceId: null, oldPublicKey: null, newPublicKey: null, ciphertext: null };
          return view(true);
        }
        if (path.endsWith("/accept")) {
          this.row!.oldDeviceId = deviceId;
          this.row!.oldPublicKey = body.publicKey!;
        } else if (path.endsWith("/reveal")) this.row!.newPublicKey = body.publicKey!;
        else if (path.endsWith("/offer")) this.row!.ciphertext = body.ciphertext!;
        return null;
      },
      delete: async () => {
        this.deletes++;
        this.row = null;
        return null;
      },
    } as unknown as Api;
  }
}

function device(server: FakeServer, id: string, history: [string, DecryptedMessage[]][] = []) {
  const imported: unknown[] = [];
  const changes: (TransferUi | null)[] = [];
  const e2ee = { exportHistory: () => history, importHistory: async (h: unknown) => (imported.push(h), ["conv-1"]) } as unknown as E2ee;
  const imports: string[][] = [];
  const t = new HistoryTransfer({ api: server.api(id), e2ee: () => e2ee, onChange: (ui) => changes.push(ui), onImported: (c) => imports.push(c) });
  return { t, imported, changes, imports, last: () => changes.at(-1) };
}

describe("transfer crypto", () => {
  it("the check code is six digits and the same from both sides' view of the keys", async () => {
    const a = await newTransferKeys();
    const b = await newTransferKeys();
    const code = await checkCode(a.publicKey, b.publicKey);
    expect(code).toMatch(/^\d{3} \d{3}$/);
    expect(await checkCode(a.publicKey, b.publicKey)).toBe(code);
    expect(await checkCode(b.publicKey, a.publicKey)).not.toBe(code);
  });

  it("commitments are a hash of the key", async () => {
    const k = await newTransferKeys();
    expect(await commitmentFor(k.publicKey)).toBe(await commitmentFor(k.publicKey));
    expect(await commitmentFor(k.publicKey)).not.toBe(await commitmentFor((await newTransferKeys()).publicKey));
  });

  it("keeps the newest messages when everything is too big to send", async () => {
    const key = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
    const noise = (n: number) => Array.from({ length: n }, () => Math.random().toString(36).repeat(8)).join("");
    const history: [string, DecryptedMessage[]][] = [["c", Array.from({ length: 400 }, (_, i) => msg(i + 1, noise(4)))]];
    const sealed = await sealHistory(key, "T1", history, 20_000);
    expect(sealed.length).toBeLessThanOrEqual(20_000);
    const back = (await openHistory(key, "T1", sealed)) as [string, DecryptedMessage[]][];
    const seqs = back[0]![1].map((m) => m.seq);
    expect(seqs.length).toBeLessThan(400);
    expect(seqs.at(-1)).toBe(400);
    // It is bound to the transfer it was made for.
    await expect(openHistory(key, "T2", sealed)).rejects.toThrow();
  });
});

describe("history transfer between two devices", () => {
  const history: [string, DecryptedMessage[]][] = [["conv-1", [msg(1, "hello"), msg(2, "world")]]];

  async function run(server: FakeServer) {
    const oldD = device(server, "OLD", history);
    const newD = device(server, "NEW");
    await newD.t.start();
    await oldD.t.checkRequests();
    return { oldD, newD };
  }

  it("moves the history, with both devices showing the same code, and leaves nothing on the server", async () => {
    const server = new FakeServer();
    const { oldD, newD } = await run(server);
    // The old device sees the request and accepts it.
    await oldD.t.accept("T1");
    await newD.t.tick(); // reveals its key
    await oldD.t.tick(); // checks the commitment, shows the code
    expect(newD.last()).toMatchObject({ step: "verify" });
    expect(oldD.last()).toMatchObject({ step: "verify" });
    expect(newD.last()!.code).toBe(oldD.last()!.code);

    // Nothing is sent until the person confirms.
    expect(server.row!.ciphertext).toBeNull();
    await oldD.t.confirm();
    expect(oldD.last()).toMatchObject({ step: "done" });
    // The server only holds ciphertext.
    expect(server.row!.ciphertext).not.toContain("hello");

    await newD.t.tick();
    expect(newD.imported).toEqual([history]);
    expect(newD.imports).toEqual([["conv-1"]]);
    expect(newD.last()).toMatchObject({ step: "done" });
    expect(server.row).toBeNull();
  });

  it("a server that swaps the new device's key is caught before anything is sent", async () => {
    const server = new FakeServer();
    const { oldD, newD } = await run(server);
    server.tamper.newPublicKey = Buffer.from((await newTransferKeys()).publicKey).toString("base64");
    await oldD.t.accept("T1");
    await newD.t.tick();
    await oldD.t.tick();
    expect(oldD.last()).toMatchObject({ step: "failed", problem: "keys_do_not_match" });
    expect(server.row).toBeNull();
    await oldD.t.confirm();
    expect(newD.imported).toEqual([]);
  });

  it("damaged or swapped ciphertext imports nothing", async () => {
    const server = new FakeServer();
    const { oldD, newD } = await run(server);
    await oldD.t.accept("T1");
    await newD.t.tick();
    await oldD.t.tick();
    await oldD.t.confirm();
    server.tamper.ciphertext = (c) => c.slice(0, -8) + "AAAAAAAA";
    await newD.t.tick();
    expect(newD.last()).toMatchObject({ step: "failed", problem: "could_not_read_history" });
    expect(newD.imported).toEqual([]);
  });

  it("cancelling on either side removes the request", async () => {
    const server = new FakeServer();
    const { oldD, newD } = await run(server);
    await oldD.t.accept("T1");
    await oldD.t.cancel();
    expect(server.row).toBeNull();
    await newD.t.tick();
    expect(newD.last()).toMatchObject({ step: "failed", problem: "transfer_ended" });
    newD.t.dismiss();
    expect(newD.last()).toBeNull();
  });

  it("the old device lists requests nobody has accepted, and stops once it has", async () => {
    const server = new FakeServer();
    const { oldD } = await run(server);
    let requests: unknown[] = [];
    const watcher = new HistoryTransfer({ api: server.api("OLD"), e2ee: () => null, onChange: (_u, r) => (requests = r), onImported: () => {} });
    await watcher.checkRequests();
    expect(requests).toEqual([{ id: "T1", newDeviceId: "NEW" }]);
    await oldD.t.accept("T1");
    expect(oldD.last()).toMatchObject({ step: "waiting", role: "old" });
  });
});

describe("E2ee.importHistory", () => {
  const make = () => new E2ee({ api: {} as Api, userId: "u1", deviceId: "d2", mls: {} as never });

  it("adds messages in order without duplicates and reports the conversations that changed", async () => {
    const e = make();
    expect(await e.importHistory([["c1", [msg(2, "b"), msg(1, "a")]]])).toEqual(["c1"]);
    expect(e.messages("c1").map((m) => m.seq)).toEqual([1, 2]);
    expect(await e.importHistory([["c1", [msg(2, "b"), msg(3, "c")]]])).toEqual(["c1"]);
    expect(await e.importHistory([["c1", [msg(3, "c")]]])).toEqual([]);
    expect(e.messages("c1").map((m) => m.payload.text)).toEqual(["a", "b", "c"]);
    expect(e.exportHistory().map(([id]) => id)).toEqual(["c1"]);
  });

  it("refuses anything malformed and imports nothing from it", async () => {
    const e = make();
    await expect(e.importHistory("nope")).rejects.toThrow("history_invalid");
    await expect(e.importHistory([["c1", [msg(1, "ok"), { seq: "x" }]]])).rejects.toThrow("history_invalid");
    await expect(e.importHistory([["c1", [{ ...msg(1, "a"), payload: { text: 5 } }]]])).rejects.toThrow("history_invalid");
    expect(e.messages("c1")).toEqual([]);
  });
});
