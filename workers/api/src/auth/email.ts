export interface EmailMessage {
  to: string;
  subject: string;
  text: string;
}

/** Everything that sends mail goes through this, so the provider can be swapped. */
export interface EmailSender {
  send(message: EmailMessage): Promise<void>;
}

/** Keeps sent messages in memory. Used by tests and local dev. */
export class StubEmailSender implements EmailSender {
  readonly sent: EmailMessage[] = [];

  constructor(private readonly log = false) {}

  async send(message: EmailMessage): Promise<void> {
    this.sent.push(message);
    // Local dev only: print the message so links can be clicked from the terminal.
    if (this.log) console.log(`[email stub] to=${message.to} subject=${message.subject}\n${message.text}`);
  }
}

/** Sends through the Resend HTTP API. Plain text only; no tracking pixels or click tracking are added. */
export class ResendEmailSender implements EmailSender {
  constructor(
    private readonly apiKey: string,
    private readonly from: string,
    private readonly fetcher: typeof fetch = fetch,
  ) {}

  async send(message: EmailMessage): Promise<void> {
    const response = await this.fetcher("https://api.resend.com/emails", {
      method: "POST",
      headers: { authorization: `Bearer ${this.apiKey}`, "content-type": "application/json" },
      body: JSON.stringify({ from: this.from, to: [message.to], subject: message.subject, text: message.text }),
    });
    if (!response.ok) {
      // Status only. The response body and the message are never logged: they hold the sign-in link.
      throw new Error(`email provider rejected the message (${response.status})`);
    }
  }
}

export interface EmailConfig {
  environment: string;
  /** Provider API key. Worker secret. */
  apiKey?: string | undefined;
  /** Sender address, on a domain verified with the provider. */
  from?: string | undefined;
}

export function createEmailSender(config: EmailConfig): EmailSender {
  if (config.environment === "development") return new StubEmailSender(true);
  if (config.apiKey && config.from) return new ResendEmailSender(config.apiKey, config.from);
  return {
    async send() {
      throw new Error("no email provider configured: set EMAIL_API_KEY and EMAIL_FROM");
    },
  };
}
