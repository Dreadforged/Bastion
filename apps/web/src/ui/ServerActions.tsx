import { useState } from "react";
import { Permission } from "@bastion/shared";
import type { AppState, Controller } from "../lib/controller.js";

/** Rename, leave or delete the server you are looking at. Shown under the channel list. */
export function ServerActions({ controller, state, serverId, onGone }: { controller: Controller; state: AppState; serverId: string; onGone: () => void }) {
  const server = state.chat.servers[serverId];
  const [confirm, setConfirm] = useState<"leave" | "delete" | null>(null);
  if (!server) return null;
  const isOwner = server.server.ownerId === state.chat.userId;
  const canRename = controller.canServer(serverId, Permission.ADMINISTRATOR);

  async function go(action: () => Promise<unknown>) {
    await action();
    setConfirm(null);
    onGone();
  }

  return (
    <div className="server-actions">
      {canRename && (
        <button
          className="link"
          onClick={() => {
            const name = prompt("New server name", server.server.name);
            if (name && name.trim() && name.trim() !== server.server.name) void controller.renameServer(serverId, name.trim());
          }}
        >
          Rename server
        </button>
      )}
      <button
        className="link"
        onClick={() => {
          const me = state.chat.userId;
          const current = me ? (server.members[me]?.nick ?? "") : "";
          const nick = prompt("Your nickname in this server (leave empty to use your display name)", current);
          if (nick !== null) void controller.setNickname(serverId, nick.trim() === "" ? null : nick.trim());
        }}
      >
        My nickname here
      </button>
      {confirm === null && (
        <button className="link" onClick={() => setConfirm(isOwner ? "delete" : "leave")}>
          {isOwner ? "Delete server…" : "Leave server…"}
        </button>
      )}
      {confirm === "leave" && (
        <p role="alert">
          Leave {server.server.name}? You can rejoin only with a new invite.{" "}
          <button onClick={() => void go(() => controller.leaveServer(serverId))}>Yes, leave</button>{" "}
          <button onClick={() => setConfirm(null)}>Cancel</button>
        </p>
      )}
      {confirm === "delete" && (
        <p role="alert">
          Delete {server.server.name} and all its channels and messages for everyone? This cannot be undone.{" "}
          <button onClick={() => void go(() => controller.deleteServer(serverId))}>Yes, delete it</button>{" "}
          <button onClick={() => setConfirm(null)}>Cancel</button>
        </p>
      )}
    </div>
  );
}

/** Rename or delete the channel you are looking at. For people with Manage Channels. */
export function ChannelActions({ controller, serverId, channelId, name, onGone }: { controller: Controller; serverId: string; channelId: string; name: string; onGone: () => void }) {
  const [confirm, setConfirm] = useState(false);
  if (!controller.can(serverId, channelId, Permission.MANAGE_CHANNELS)) return null;
  return (
    <span className="channel-actions">
      <button
        className="link"
        onClick={() => {
          const next = prompt("New channel name", name);
          if (next && next.trim() && next.trim() !== name) void controller.renameChannel(serverId, channelId, next.trim());
        }}
      >
        Rename
      </button>{" "}
      {!confirm ? (
        <button className="link" onClick={() => setConfirm(true)}>
          Delete…
        </button>
      ) : (
        <>
          Delete #{name} and its messages for everyone?{" "}
          <button
            onClick={() =>
              void controller.deleteChannel(serverId, channelId).then(() => {
                setConfirm(false);
                onGone();
              })
            }
          >
            Yes, delete it
          </button>{" "}
          <button onClick={() => setConfirm(false)}>Cancel</button>
        </>
      )}
    </span>
  );
}
