import { useEffect, useState, type ReactNode } from "react";
import { tokenFromHash, type AuthClient } from "../lib/auth.js";
import type { Controller } from "../lib/controller.js";
import { errorText } from "./SafetyGate.js";

type Mode = "sign-in" | "sign-up" | "add-device" | "recover";

function defaultDeviceName(): string {
  const ua = navigator.userAgent;
  const browser = /Firefox/.test(ua) ? "Firefox" : /Edg/.test(ua) ? "Edge" : /Chrome/.test(ua) ? "Chrome" : /Safari/.test(ua) ? "Safari" : "Browser";
  return `${browser} on ${navigator.platform || "this device"}`.slice(0, 64);
}

export function AuthScreen({ controller, auth, notice, devTools = null }: { controller: Controller; auth: AuthClient; notice?: string | null; devTools?: ReactNode }) {
  const [mode, setMode] = useState<Mode>("sign-in");
  const [email, setEmail] = useState("");
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [recoveryCode, setRecoveryCode] = useState<string | null>(null);
  const [code, setCode] = useState("");
  // A recovery code gives a one-time token, used exactly like the one in an emailed link.
  const [enrollToken, setEnrollToken] = useState<string | null>(null);
  // Waiting for a signed-in device to approve this one: the code to compare, and the token to use once it does.
  const [approval, setApproval] = useState<{ code: string; token: string } | null>(null);
  const token = tokenFromHash(location.hash) ?? enrollToken;

  useEffect(() => {
    if (!approval) return;
    let stopped = false;
    const timer = setInterval(() => {
      auth.approvalReady(approval.token).then(
        (ready) => {
          if (ready && !stopped) {
            setApproval(null);
            setEnrollToken(approval.token);
          }
        },
        () => {
          if (!stopped) {
            setApproval(null);
            setError("approval_expired");
          }
        },
      );
    }, 3000);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [approval, auth]);

  async function run(fn: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (err) {
      setError(err instanceof Error ? err.message : "something_went_wrong");
    } finally {
      setBusy(false);
    }
  }

  // Opened from the emailed link: register a passkey for this device.
  if (token && !recoveryCode) {
    return (
      <main className="auth">
        <h1>Bastion</h1>
        <p>Create a passkey to finish. Your device will ask you to confirm.</p>
        <button
          disabled={busy}
          onClick={() =>
            run(async () => {
              const result = await auth.register(token, defaultDeviceName());
              history.replaceState(null, "", location.pathname);
              setEnrollToken(null);
              if (result.recoveryCode) setRecoveryCode(result.recoveryCode);
              else await controller.connect();
            })
          }
        >
          Create passkey
        </button>
        {error && <p role="alert" className="error">{error}</p>}
      </main>
    );
  }

  if (approval) {
    return (
      <main className="auth">
        <h1>Waiting for approval</h1>
        <p>On a device that is already signed in, open Settings and approve this request. It should show this code:</p>
        <pre className="code">{approval.code}</pre>
        <p className="hint">If the codes differ, deny the request. It expires in 15 minutes.</p>
        <button className="link" onClick={() => setApproval(null)}>Cancel</button>
      </main>
    );
  }

  if (recoveryCode) {
    return (
      <main className="auth">
        <h1>Save your recovery code</h1>
        <p>This is the only way back in if you lose every device. It is shown once and we can't show it again.</p>
        <pre className="code">{recoveryCode}</pre>
        <button onClick={() => run(() => controller.connect())}>I've saved it</button>
      </main>
    );
  }

  return (
    <main className="auth">
      <h1>Bastion</h1>
      <p className="tag">Private chat. Only the people in a conversation can read it. The alpha is for people 18 and older.</p>
      {mode === "sign-in" && (
        <>
          <button disabled={busy} onClick={() => run(async () => { await auth.signIn(); await controller.connect(); })}>
            Sign in with a passkey
          </button>
          <p>
            <button className="link" onClick={() => setMode("sign-up")}>Create an account</button>
            {" · "}
            <button className="link" onClick={() => setMode("add-device")}>Add this device</button>
            {" · "}
            <button className="link" onClick={() => setMode("recover")}>Use a recovery code</button>
          </p>
        </>
      )}
      {mode === "recover" && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void run(async () => setEnrollToken(await auth.recover(email, code.replace(/[\s-]/g, "").toUpperCase())));
          }}
        >
          <p>Lost every device? Enter your email and the recovery code you saved at sign-up. You will then create a new passkey on this device.</p>
          <label>
            Email
            <input type="email" required autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} />
          </label>
          <label>
            Recovery code
            <input required autoComplete="off" spellCheck={false} value={code} onChange={(e) => setCode(e.target.value)} />
          </label>
          <button disabled={busy}>Continue</button>
          <p><button type="button" className="link" onClick={() => setMode("sign-in")}>Back</button></p>
        </form>
      )}
      {mode !== "sign-in" && mode !== "recover" && !sent && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void run(async () => {
              if (mode === "sign-up") await auth.startSignup(email);
              else await auth.sendDeviceLink(email);
              setSent(true);
            });
          }}
        >
          <label>
            Email
            <input type="email" required autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} />
          </label>
          <button disabled={busy}>{mode === "sign-up" ? "Email me a link" : "Email me a device link"}</button>
          {mode === "add-device" && (
            <button
              type="button"
              disabled={busy || email === ""}
              onClick={() =>
                run(async () => {
                  const r = await auth.requestDeviceApproval(email, defaultDeviceName());
                  setApproval({ code: r.code, token: r.token });
                })
              }
            >
              Ask my other device to approve
            </button>
          )}
          <p><button type="button" className="link" onClick={() => setMode("sign-in")}>Back</button></p>
        </form>
      )}
      {sent && <p>Check your email for a link. It expires in 15 minutes.</p>}
      {error && <p role="alert" className="error">{error}</p>}
      {!error && notice && <p role="alert" className="error">{errorText(notice)}</p>}
      {devTools}
    </main>
  );
}
