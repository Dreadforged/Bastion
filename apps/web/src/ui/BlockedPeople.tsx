import { useEffect } from "react";
import type { AppState, Controller } from "../lib/controller.js";
import { nameFor } from "../lib/names.js";

/** People you have blocked, with a way to undo it. */
export function BlockedPeople({ controller, state }: { controller: Controller; state: AppState }) {
  const wanted = state.blocks.join(",");
  useEffect(() => {
    if (wanted) void controller.ensureProfiles(wanted.split(","));
  }, [controller, wanted]);

  return (
    <>
      <h3>Blocked people</h3>
      <p className="hint">
        Blocked people are not told. You will not get new DMs or message requests from each other, and their messages are hidden on your devices. Existing
        conversations stay, and they can still see you in servers you share. To remove someone from a server, ask a moderator.
      </p>
      {state.blocks.length === 0 ? (
        <p className="hint">You have not blocked anyone.</p>
      ) : (
        <ul>
          {state.blocks.map((id) => (
            <li key={id}>
              {nameFor(state, id)}{" "}
              <button className="link" onClick={() => void controller.unblockUser(id)}>
                Unblock
              </button>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
