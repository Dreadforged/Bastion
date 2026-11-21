/**
 * Abuse scanning of public-channel images (known-bad hash matching), run after
 * metadata is stripped and before a file can be used.
 *
 * Scope: only PUBLIC images, which the server can legitimately read. Private
 * files (DMs, encrypted conversations) are encrypted on the device before they
 * are uploaded, so the server only ever holds ciphertext and nothing here can
 * look at them. That is by design.
 *
 * Scanners are swappable: implement `ImageScanner` and pick it in
 * `scannerFromEnv`. Every scanner here fails closed. The only way a file goes
 * live is an explicit `clean` from every scanner in play; anything odd (a
 * thrown error, a timeout, a bad reply, an unknown verdict) is `error`, which
 * keeps the file pending and never serves it.
 */

export type ScanVerdict =
  /** Nothing found. The file may be used. */
  | { verdict: "clean" }
  /** A known-bad match. The file is deleted and never served. */
  | { verdict: "match"; reference?: string }
  /** The scan could not run. The file stays pending and the client retries. */
  | { verdict: "error" };

export interface ScanInput {
  fileId: string;
  /** Not sent to outside services. */
  uploaderId: string;
  contentType: string;
  /** The stripped image bytes. */
  bytes: Uint8Array;
  /** Lowercase hex SHA-256 of `bytes`. */
  sha256: string;
}

export interface ImageScanner {
  scan(input: ScanInput): Promise<ScanVerdict>;
}

const ERROR: ScanVerdict = { verdict: "error" };

/** Accepts only the three known shapes. Anything else is an error. */
export function parseVerdict(value: unknown): ScanVerdict {
  if (typeof value !== "object" || value === null) return ERROR;
  const v = value as Record<string, unknown>;
  if (v.verdict === "clean") return { verdict: "clean" };
  if (v.verdict === "match") {
    return typeof v.reference === "string" && v.reference.length <= 200 ? { verdict: "match", reference: v.reference } : { verdict: "match" };
  }
  return ERROR;
}

/**
 * What runs when no scanner is configured: nothing is allowed through, so
 * public uploads stay off until an operator sets one up.
 */
export class UnavailableScanner implements ImageScanner {
  async scan(): Promise<ScanVerdict> {
    return ERROR;
  }
}

/**
 * Local development only. Lets everything through. `scannerFromEnv` only hands
 * this out when the Worker is running with the local dev seed.
 */
export class InsecureAllowAllScanner implements ImageScanner {
  async scan(): Promise<ScanVerdict> {
    return { verdict: "clean" };
  }
}

/**
 * Exact-copy matching against the `blocked_hashes` table: SHA-256 of the
 * stripped bytes. Catches re-uploads of anything already blocked (including
 * files a vendor matched earlier and items removed after a takedown report).
 * It does NOT catch re-encoded or edited copies; that needs perceptual
 * hashing, which comes from a vendor via `HttpScanner`.
 */
export class HashListScanner implements ImageScanner {
  constructor(private readonly db: D1Database) {}

  async scan(input: ScanInput): Promise<ScanVerdict> {
    try {
      const hit = await this.db.prepare("SELECT reference FROM blocked_hashes WHERE sha256 = ?").bind(input.sha256).first<{ reference: string | null }>();
      return hit ? { verdict: "match", ...(hit.reference ? { reference: hit.reference } : {}) } : { verdict: "clean" };
    } catch {
      return ERROR;
    }
  }
}

export interface HttpScannerOptions {
  url: string;
  /** Sent as `Authorization: Bearer <token>`. */
  token?: string | undefined;
  timeoutMs?: number | undefined;
  fetch?: typeof fetch | undefined;
}

/**
 * Sends the stripped image to a scanning service you run or rent and reads
 * back a verdict.
 *
 *   POST <url>
 *   content-type: <image type>        body: the image bytes
 *   -> 200 {"verdict":"clean"} | {"verdict":"match","reference":"..."}
 *
 * Only the bytes, their type and their SHA-256 (`x-content-sha256`) leave the
 * Worker; no user id, file id or address. Any non-200, timeout, network
 * failure or reply that is not exactly one of the verdicts is `error`.
 * A vendor with a different API gets a small adapter service in front of it,
 * or its own `ImageScanner`.
 */
export class HttpScanner implements ImageScanner {
  private readonly timeoutMs: number;
  private readonly doFetch: typeof fetch;

  constructor(private readonly options: HttpScannerOptions) {
    this.timeoutMs = options.timeoutMs ?? 10_000;
    this.doFetch = options.fetch ?? ((...args) => fetch(...args));
  }

  async scan(input: ScanInput): Promise<ScanVerdict> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const headers: Record<string, string> = { "content-type": input.contentType, "x-content-sha256": input.sha256 };
      if (this.options.token) headers.authorization = `Bearer ${this.options.token}`;
      const res = await this.doFetch(this.options.url, { method: "POST", headers, body: input.bytes, signal: controller.signal, redirect: "error" });
      if (res.status !== 200) return ERROR;
      return parseVerdict(await res.json());
    } catch {
      return ERROR;
    } finally {
      clearTimeout(timer);
    }
  }
}

/**
 * Runs several scanners in order. A match from any wins. It is clean only if
 * every scanner said clean; one error makes the whole result an error, unless
 * a later scanner finds a match (which is still the right answer).
 */
export class ChainScanner implements ImageScanner {
  constructor(private readonly scanners: readonly ImageScanner[]) {}

  async scan(input: ScanInput): Promise<ScanVerdict> {
    if (this.scanners.length === 0) return ERROR;
    let result: ScanVerdict = { verdict: "clean" };
    for (const scanner of this.scanners) {
      let verdict: ScanVerdict;
      try {
        verdict = parseVerdict(await scanner.scan(input));
      } catch {
        verdict = ERROR;
      }
      if (verdict.verdict === "match") return verdict;
      if (verdict.verdict === "error") result = ERROR;
    }
    return result;
  }
}

/** Settings read from the Worker's environment. */
export interface ScannerEnv {
  /** Comma separated: `hashlist`, `http`, or `insecure-allow-all` (local dev only). Unset means no scanner. */
  SCANNER?: string | undefined;
  SCANNER_URL?: string | undefined;
  SCANNER_TOKEN?: string | undefined;
  SCANNER_TIMEOUT_MS?: string | undefined;
  /** "local" when running the local dev seed. */
  DEV_SEED?: string | undefined;
}

/**
 * Build the scanner from settings. Unknown names, a missing URL or a
 * misconfiguration all give `UnavailableScanner`, so a typo blocks public
 * uploads instead of opening them.
 */
export function scannerFromEnv(env: ScannerEnv, db: D1Database, fetchImpl?: typeof fetch): ImageScanner {
  const names = (env.SCANNER ?? "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
  if (names.length === 0) return new UnavailableScanner();
  const scanners: ImageScanner[] = [];
  for (const name of names) {
    if (name === "hashlist") {
      scanners.push(new HashListScanner(db));
    } else if (name === "http") {
      if (!env.SCANNER_URL?.startsWith("https://")) return new UnavailableScanner();
      const timeout = env.SCANNER_TIMEOUT_MS ? Number(env.SCANNER_TIMEOUT_MS) : undefined;
      if (timeout !== undefined && !(timeout > 0 && timeout <= 30_000)) return new UnavailableScanner();
      scanners.push(new HttpScanner({ url: env.SCANNER_URL, token: env.SCANNER_TOKEN, timeoutMs: timeout, fetch: fetchImpl }));
    } else if (name === "insecure-allow-all" && env.DEV_SEED === "local") {
      scanners.push(new InsecureAllowAllScanner());
    } else {
      return new UnavailableScanner();
    }
  }
  return scanners.length === 1 ? scanners[0]! : new ChainScanner(scanners);
}
