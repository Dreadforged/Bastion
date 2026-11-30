import { useCallback, useEffect, useState } from "react";
import type { schemas } from "@bastion/shared";
import type { Controller } from "../lib/controller.js";

function when(ms: number | null): string {
  return ms === null ? "never seen" : new Date(ms).toLocaleString();
}

/**
 * The devices signed in to this account, and new devices asking to join. A request shows a
 * six digit code that must match the one on the new device before you approve it.
 */
export function Devices({ controller }: { controller: Controller }) {
  const [devices, setDevices] = useState<schemas.Device[] | null>(null);
  const [requests, setRequests] = useState<schemas.PendingDeviceRequest[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [confirmRevoke, setConfirmRevoke] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      const [d, r] = await Promise.all([controller.devices(), controller.deviceRequests()]);
      setDevices(d);
      setRequests(r);
      setError(null);
    } catch {
      setError("Could not load your devices.");
    }
  }, [controller]);

  useEffect(() => {
    void refresh();
    // A new device waits for approval, so look for requests while this page is open.
    const timer = setInterval(() => void refresh(), 10_000);
    return () => clearInterval(timer);
  }, [refresh]);

  async function act(fn: () => Promise<unknown>) {
    try {
      await fn();
    } catch {
      setError("That did not work. It may have expired.");
    }
    await refresh();
  }

  return (
    <>
      <h3>Sign-in and devices</h3>
      <p className="hint">
        Every device that can sign in to your account. If you see one you do not recognise, remove it. That signs it out and takes it out of your
        encrypted conversations.
      </p>
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      {requests.map((r) => (
        <div key={r.id} role="alert" className="notice">
          <p>
            <strong>{r.deviceName}</strong> wants to join your account. Only approve it if the code on that device is <strong>{r.code}</strong>.
          </p>
          <div className="controls">
            <button onClick={() => void act(() => controller.answerDeviceRequest(r.id, true))}>Approve</button>
            <button onClick={() => void act(() => controller.answerDeviceRequest(r.id, false))}>Deny</button>
          </div>
        </div>
      ))}
      <ul className="devices">
        {(devices ?? []).map((d) => (
          <li key={d.id}>
            {d.name}
            {d.current && <small> (this device)</small>}
            <small> · last seen {when(d.lastSeenAt)}</small>
            {!d.current &&
              (confirmRevoke === d.id ? (
                <>
                  {" "}
                  <button className="link" onClick={() => void act(() => controller.revokeDevice(d.id)).then(() => setConfirmRevoke(null))}>
                    Yes, remove it
                  </button>{" "}
                  <button className="link" onClick={() => setConfirmRevoke(null)}>
                    Cancel
                  </button>
                </>
              ) : (
                <>
                  {" "}
                  <button className="link" onClick={() => setConfirmRevoke(d.id)}>
                    Remove
                  </button>
                </>
              ))}
          </li>
        ))}
      </ul>
    </>
  );
}
