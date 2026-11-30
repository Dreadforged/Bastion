import { useEffect, useState } from "react";
import type { Controller } from "../lib/controller.js";
import { ApiError } from "../lib/http.js";

const PROBLEMS: Record<string, string> = {
  username_taken: "That username is taken. Try another.",
  username_required: "Pick a username first.",
  invalid_request: "Usernames are 3 to 32 letters, digits, dots or underscores, and cannot be a reserved word. Display names are up to 32 characters.",
  rate_limited: "You have changed your names a lot lately. Try again later.",
};

/** Your username (unique) and display name (what people see). Per-server nicknames are set from each server. */
export function ProfileSettings({ controller }: { controller: Controller }) {
  const [loaded, setLoaded] = useState(false);
  const [username, setUsername] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  useEffect(() => {
    // A late answer must not overwrite what the person has started typing (or an earlier, repeated load).
    let current = true;
    controller.myProfile().then(
      (p) => {
        if (!current) return;
        setUsername(p?.username ?? "");
        setDisplayName(p?.displayName ?? "");
        setLoaded(true);
      },
      () => current && setMessage("Could not load your names."),
    );
    return () => {
      current = false;
    };
  }, [controller]);

  async function save() {
    setBusy(true);
    setMessage(null);
    try {
      const saved = await controller.saveProfile({ username, displayName: displayName.trim() === "" ? null : displayName });
      setUsername(saved.username);
      setDisplayName(saved.displayName ?? "");
      setMessage("Saved.");
    } catch (err) {
      setMessage(err instanceof ApiError ? (PROBLEMS[err.code] ?? "Could not save that.") : "Could not save that.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <h3>Your names</h3>
      <p className="hint">
        Your username is unique to you and cannot be searched for. Your display name is what people see first, and anyone can have the same one. You can set a
        different nickname inside each server.
      </p>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <label>
          Username
          <input value={username} disabled={!loaded} autoComplete="off" spellCheck={false} onChange={(e) => setUsername(e.target.value)} />
        </label>
        <label>
          Display name (optional)
          <input value={displayName} disabled={!loaded} maxLength={32} onChange={(e) => setDisplayName(e.target.value)} />
        </label>
        <button disabled={busy || !loaded || username.trim() === ""}>Save</button>
        {message && (
          <p role="status" className="hint">
            {message}
          </p>
        )}
      </form>
    </>
  );
}
