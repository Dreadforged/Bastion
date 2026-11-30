import { describe, expect, it } from "vitest";
import { HttpLiveKitAdmin, issueToken, type LiveKitConfig } from "../src/voice/livekit.js";

// The settings in docs/ops/livekit-local.md: a local `livekit-server --dev`.
const LOCAL: LiveKitConfig = { url: "ws://localhost:7880", apiKey: "devkey", apiSecret: "secret" };

function b64urlToBytes(value: string): Uint8Array {
  const padded = value.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(value.length / 4) * 4, "=");
  return Uint8Array.from(atob(padded), (c) => c.charCodeAt(0));
}

async function verifies(jwt: string, secret: string): Promise<boolean> {
  const [h, p, s] = jwt.split(".") as [string, string, string];
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
  return crypto.subtle.verify("HMAC", key, b64urlToBytes(s) as Uint8Array<ArrayBuffer>, new TextEncoder().encode(`${h}.${p}`));
}

describe("local LiveKit dev settings", () => {
  it("signs tokens a dev server accepts: devkey as issuer, HS256 with the dev secret", async () => {
    const { token } = await issueToken(LOCAL, { roomId: "r".repeat(32), participantId: "p".repeat(32), canPublish: true, canShare: false }, 5_000_000);
    const payload = JSON.parse(new TextDecoder().decode(b64urlToBytes(token.split(".")[1]!)));
    expect(payload.iss).toBe("devkey");
    expect(payload.video.room).toBe("r".repeat(32));
    expect(await verifies(token, "secret")).toBe(true);
    expect(await verifies(token, "other")).toBe(false);
  });

  it("sends admin calls to the plain http address of a ws:// URL, with or without a trailing slash", async () => {
    for (const url of ["ws://localhost:7880", "ws://localhost:7880/"]) {
      const urls: string[] = [];
      const fetcher = (async (u: string) => {
        urls.push(u);
        return new Response("{}");
      }) as unknown as typeof fetch;
      await new HttpLiveKitAdmin({ ...LOCAL, url }, () => 1_000_000, fetcher).removeParticipant("r".repeat(32), "p".repeat(32));
      expect(urls).toEqual(["http://localhost:7880/twirp/livekit.RoomService/RemoveParticipant"]);
    }
  });
});
