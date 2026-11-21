import { describe, expect, it } from "vitest";
import { ResendEmailSender, StubEmailSender, createEmailSender } from "../src/auth/email.js";

const message = { to: "a@example.com", subject: "Your sign-in link", text: "https://app.test/#token=abc" };

describe("ResendEmailSender", () => {
  it("posts the message with the key in the auth header", async () => {
    let seen: { url: string; init: RequestInit } | undefined;
    const fetcher = (async (url: string, init: RequestInit) => {
      seen = { url, init };
      return new Response("{}", { status: 200 });
    }) as unknown as typeof fetch;
    await new ResendEmailSender("key-123", "Bastion <login@mail.example.test>", fetcher).send(message);
    expect(seen?.url).toBe("https://api.resend.com/emails");
    expect((seen?.init.headers as Record<string, string>).authorization).toBe("Bearer key-123");
    expect(JSON.parse(seen?.init.body as string)).toEqual({
      from: "Bastion <login@mail.example.test>",
      to: ["a@example.com"],
      subject: message.subject,
      text: message.text,
    });
  });

  it("throws on a provider error without leaking the link", async () => {
    const fetcher = (async () => new Response("bad", { status: 422 })) as unknown as typeof fetch;
    const error = await new ResendEmailSender("k", "f@example.test", fetcher).send(message).catch((e: Error) => e);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toContain("422");
    expect((error as Error).message).not.toContain("token=abc");
  });
});

describe("createEmailSender", () => {
  it("uses the stub in development", () => {
    expect(createEmailSender({ environment: "development" })).toBeInstanceOf(StubEmailSender);
  });

  it("uses the provider when key and from are set", () => {
    expect(createEmailSender({ environment: "production", apiKey: "k", from: "f@example.test" })).toBeInstanceOf(ResendEmailSender);
  });

  it("fails closed outside development without config", async () => {
    await expect(createEmailSender({ environment: "production" }).send(message)).rejects.toThrow(/EMAIL_API_KEY/);
    await expect(createEmailSender({ environment: "staging", apiKey: "k" }).send(message)).rejects.toThrow();
  });
});
