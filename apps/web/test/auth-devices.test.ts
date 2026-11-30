import { describe, expect, it } from "vitest";
import { AuthClient } from "../src/lib/auth.js";
import { Api, MemoryTokenStore } from "../src/lib/http.js";

const TOKENS = { accessToken: "a".repeat(43), refreshToken: "r".repeat(43), accessExpiresAt: Date.now() + 1e6, refreshExpiresAt: Date.now() + 1e7 };

function client(answer: (method: string, path: string) => Response) {
  const calls: string[] = [];
  const fetch = async (url: string | URL | Request, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    const path = new URL(String(url), "http://h").pathname;
    calls.push(`${method} ${path}`);
    return answer(method, path);
  };
  const api = new Api({ baseUrl: "", store: new MemoryTokenStore(TOKENS as never), fetch });
  return { auth: new AuthClient(api), calls };
}

describe("device approval and recovery requests", () => {
  it("asks for approval, lists requests and answers them on the right routes", async () => {
    const { auth, calls } = client(() => new Response(JSON.stringify({ requestId: "r", token: "t", code: "123456", expiresAt: 1 }), { status: 200 }));
    expect((await auth.requestDeviceApproval("a@example.test", "Chrome on Windows")).code).toBe("123456");
    await auth.deviceRequests();
    await auth.answerDeviceRequest("R1", true);
    await auth.answerDeviceRequest("R1", false);
    await auth.revokeDevice("D1");
    expect(calls).toEqual([
      "POST /auth/devices/requests",
      "GET /auth/devices/requests",
      "POST /auth/devices/requests/R1/approve",
      "POST /auth/devices/requests/R1/deny",
      "DELETE /auth/devices/D1",
    ]);
  });

  it("approvalReady is false while pending, true once approved, and throws on other errors", async () => {
    let answer = new Response(JSON.stringify({ error: "pending_approval" }), { status: 409 });
    const { auth } = client(() => answer);
    expect(await auth.approvalReady("t")).toBe(false);
    answer = new Response("{}", { status: 200 });
    expect(await auth.approvalReady("t")).toBe(true);
    answer = new Response(JSON.stringify({ error: "invalid_token" }), { status: 401 });
    await expect(auth.approvalReady("t")).rejects.toThrow("invalid_token");
  });

  it("a recovery code buys an enrollment token", async () => {
    const { auth, calls } = client(() => new Response(JSON.stringify({ token: "T".repeat(43) }), { status: 200 }));
    expect(await auth.recover("a@example.test", "ABCDE-FGHJK-MNPQR-STVWX")).toBe("T".repeat(43));
    expect(calls).toEqual(["POST /auth/recover"]);
  });
});
