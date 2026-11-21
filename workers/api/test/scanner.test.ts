import { describe, expect, it } from "vitest";
import {
  ChainScanner,
  HashListScanner,
  HttpScanner,
  InsecureAllowAllScanner,
  UnavailableScanner,
  parseVerdict,
  scannerFromEnv,
  type ImageScanner,
  type ScanInput,
  type ScanVerdict,
} from "../src/files/scanner.js";
import { createTestD1 } from "./d1.js";

const input: ScanInput = { fileId: "file-1", uploaderId: "user-1", contentType: "image/png", bytes: Uint8Array.of(1, 2, 3), sha256: "ab".repeat(32) };
const fixed = (v: ScanVerdict | "throw"): ImageScanner => ({
  scan: async () => {
    if (v === "throw") throw new Error("boom");
    return v;
  },
});

describe("parseVerdict", () => {
  it("accepts only the known verdicts", () => {
    expect(parseVerdict({ verdict: "clean" })).toEqual({ verdict: "clean" });
    expect(parseVerdict({ verdict: "match", reference: "r" })).toEqual({ verdict: "match", reference: "r" });
    expect(parseVerdict({ verdict: "match", reference: 5 })).toEqual({ verdict: "match" });
    for (const bad of [null, undefined, "clean", 1, {}, { verdict: "ok" }, { verdict: "CLEAN" }, { clean: true }]) {
      expect(parseVerdict(bad)).toEqual({ verdict: "error" });
    }
  });
});

describe("HashListScanner", () => {
  it("matches a blocked hash and passes others", async () => {
    const db = createTestD1();
    await db.prepare("INSERT INTO blocked_hashes (sha256, reference, created_at) VALUES (?, ?, 1)").bind(input.sha256, "takedown-9").run();
    const scanner = new HashListScanner(db);
    expect(await scanner.scan(input)).toEqual({ verdict: "match", reference: "takedown-9" });
    expect(await scanner.scan({ ...input, sha256: "cd".repeat(32) })).toEqual({ verdict: "clean" });
  });

  it("errors when the database fails", async () => {
    const db = {
      prepare: () => {
        throw new Error("down");
      },
    } as unknown as D1Database;
    expect(await new HashListScanner(db).scan(input)).toEqual({ verdict: "error" });
  });
});

describe("HttpScanner", () => {
  const reply = (status: number, body: unknown) => (async () => new Response(typeof body === "string" ? body : JSON.stringify(body), { status })) as unknown as typeof fetch;

  it("sends only the bytes, type, hash and token, and reads the verdict", async () => {
    let seen: { url: string; init: RequestInit } | undefined;
    const fetchStub = (async (url: string, init: RequestInit) => {
      seen = { url, init };
      return new Response(JSON.stringify({ verdict: "match", reference: "r1" }));
    }) as unknown as typeof fetch;
    const s = new HttpScanner({ url: "https://scan.test/check", token: "tok", fetch: fetchStub });
    expect(await s.scan(input)).toEqual({ verdict: "match", reference: "r1" });
    expect(seen!.url).toBe("https://scan.test/check");
    expect(seen!.init.headers).toEqual({ "content-type": "image/png", "x-content-sha256": input.sha256, authorization: "Bearer tok" });
    expect(seen!.init.redirect).toBe("error");
    // No user or file id leaves the Worker.
    expect(JSON.stringify(seen!.init.headers)).not.toContain("user-1");
    expect(JSON.stringify(seen!.init.headers)).not.toContain("file-1");
  });

  it("reads clean", async () => {
    expect(await new HttpScanner({ url: "https://scan.test", fetch: reply(200, { verdict: "clean" }) }).scan(input)).toEqual({ verdict: "clean" });
  });

  it("fails closed on bad status, bad body and network failure", async () => {
    const boom = (async () => {
      throw new Error("net");
    }) as unknown as typeof fetch;
    for (const f of [reply(500, { verdict: "clean" }), reply(204, ""), reply(200, "not json"), reply(200, { verdict: "maybe" }), boom]) {
      expect(await new HttpScanner({ url: "https://scan.test", fetch: f }).scan(input)).toEqual({ verdict: "error" });
    }
  });

  it("fails closed on a timeout", async () => {
    const hang = ((_u: string, init: RequestInit) =>
      new Promise((_, reject) => init.signal!.addEventListener("abort", () => reject(new Error("aborted"))))) as unknown as typeof fetch;
    expect(await new HttpScanner({ url: "https://scan.test", timeoutMs: 20, fetch: hang }).scan(input)).toEqual({ verdict: "error" });
  });
});

describe("ChainScanner", () => {
  const clean = { verdict: "clean" } as const;
  const match = { verdict: "match", reference: "m" } as const;
  const error = { verdict: "error" } as const;

  it("is clean only when every scanner is clean", async () => {
    expect(await new ChainScanner([fixed(clean), fixed(clean)]).scan(input)).toEqual(clean);
    expect(await new ChainScanner([fixed(clean), fixed(error)]).scan(input)).toEqual(error);
    expect(await new ChainScanner([fixed("throw"), fixed(clean)]).scan(input)).toEqual(error);
  });

  it("a match wins over errors and cleans", async () => {
    expect(await new ChainScanner([fixed(error), fixed(match)]).scan(input)).toEqual(match);
    expect(await new ChainScanner([fixed(clean), fixed(match)]).scan(input)).toEqual(match);
  });

  it("an empty chain is an error", async () => {
    expect(await new ChainScanner([]).scan(input)).toEqual(error);
  });
});

describe("scannerFromEnv", () => {
  const db = createTestD1();
  const kind = (env: Parameters<typeof scannerFromEnv>[0]) => scannerFromEnv(env, db).constructor;

  it("fails closed with nothing configured or anything wrong", () => {
    expect(kind({})).toBe(UnavailableScanner);
    expect(kind({ SCANNER: "" })).toBe(UnavailableScanner);
    expect(kind({ SCANNER: "typo" })).toBe(UnavailableScanner);
    expect(kind({ SCANNER: "hashlist,typo" })).toBe(UnavailableScanner);
    expect(kind({ SCANNER: "http" })).toBe(UnavailableScanner);
    expect(kind({ SCANNER: "http", SCANNER_URL: "http://plain.test" })).toBe(UnavailableScanner);
    expect(kind({ SCANNER: "http", SCANNER_URL: "https://s.test", SCANNER_TIMEOUT_MS: "abc" })).toBe(UnavailableScanner);
    expect(kind({ SCANNER: "http", SCANNER_URL: "https://s.test", SCANNER_TIMEOUT_MS: "999999" })).toBe(UnavailableScanner);
  });

  it("allows allow-all only in local dev", () => {
    expect(kind({ SCANNER: "insecure-allow-all" })).toBe(UnavailableScanner);
    expect(kind({ SCANNER: "insecure-allow-all", DEV_SEED: "local" })).toBe(InsecureAllowAllScanner);
  });

  it("builds the real scanners", () => {
    expect(kind({ SCANNER: "hashlist" })).toBe(HashListScanner);
    expect(kind({ SCANNER: "http", SCANNER_URL: "https://s.test" })).toBe(HttpScanner);
    expect(kind({ SCANNER: " HashList , http ", SCANNER_URL: "https://s.test" })).toBe(ChainScanner);
  });
});
