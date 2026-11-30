import { Permission, type schemas } from "@bastion/shared";
import { useEffect, useRef, useState } from "react";
import type { AppState, Controller } from "../lib/controller.js";
import { sortedChannels, typingUsers } from "../lib/store.js";
import { MAX_ATTACHMENTS, type Attachment } from "../lib/attachments.js";
import { ErrorBoundary } from "./ErrorBoundary.js";
import { MemberList } from "./Members.js";
import { attachFile, Attachments, ReportButton } from "./MessageParts.js";
import { adminTabs, ServerAdmin } from "./ServerAdmin.js";
import { Home, PeoplePanel, PickAChannel } from "./Home.js";
import { ChannelActions, ServerActions } from "./ServerActions.js";
import { Settings } from "./Settings.js";
import { CallAlerts, CallBar, VoiceParticipants, voiceErrorText } from "./Voice.js";

import { idsToName, nameFor } from "../lib/names.js";

export { shortId } from "../lib/names.js";

type View = { kind: "channel"; serverId: string; channelId: string } | { kind: "dm"; conversationId: string } | { kind: "settings" } | { kind: "admin"; serverId: string } | { kind: "none" };

export function Shell({ controller, state }: { controller: Controller; state: AppState }) {
  const [serverId, setServerId] = useState<string | null>(null);
  const [view, setView] = useState<View>({ kind: "none" });
  const servers = Object.values(state.chat.servers);
  const server = serverId ? state.chat.servers[serverId] : undefined;

  // Look up names for the people on screen. Already-seen ids are skipped inside the controller.
  const wanted = idsToName(state, serverId).join(",");
  useEffect(() => {
    if (wanted) void controller.ensureProfiles(wanted.split(","));
  }, [controller, wanted]);

  // Leave a server that went away (deleted, kicked, left).
  useEffect(() => {
    if (serverId && !state.chat.servers[serverId]) {
      setServerId(null);
      setView({ kind: "none" });
    }
  }, [serverId, state.chat.servers]);

  function pickChannel(sid: string, cid: string) {
    setView({ kind: "channel", serverId: sid, channelId: cid });
    void controller.openChannel(sid, cid);
  }

  return (
    <div className="shell">
      <nav className="rail" aria-label="Servers">
        <button className={serverId === null ? "active" : ""} title="Direct messages" onClick={() => setServerId(null)}>
          DM
        </button>
        {servers.map((s) => (
          <button key={s.server.id} className={serverId === s.server.id ? "active" : ""} title={s.server.name} onClick={() => setServerId(s.server.id)}>
            {s.server.name.slice(0, 2).toUpperCase()}
          </button>
        ))}
        <button
          className="action"
          title="Create a server"
          onClick={() => {
            const name = prompt("Server name");
            if (name) void controller.createServer(name);
          }}
        >
          +
        </button>
        <button
          className="action"
          title="Join with an invite code"
          onClick={() => {
            const code = prompt("Invite code");
            if (code) void controller.joinInvite(code.trim());
          }}
        >
          Join
        </button>
        <button className="action" title="Privacy and data" onClick={() => setView({ kind: "settings" })}>
          Privacy
        </button>
        <button className="signout" onClick={() => void controller.signOut()}>
          Sign out
        </button>
      </nav>

      <aside className="sidebar">
        {server ? (
          <>
            <h2>{server.server.name}</h2>
            <ChannelList controller={controller} serverId={server.server.id} state={state} view={view} onPick={pickChannel} />
            <ServerActions
              controller={controller}
              state={state}
              serverId={server.server.id}
              onGone={() => {
                setServerId(null);
                setView({ kind: "none" });
              }}
            />
            {adminTabs(controller, server.server.id).length > 0 && (
              <button className={view.kind === "admin" ? "active" : ""} onClick={() => setView({ kind: "admin", serverId: server.server.id })}>
                Moderation
              </button>
            )}
          </>
        ) : (
          <DmList controller={controller} state={state} view={view} onOpen={(conversationId) => setView({ kind: "dm", conversationId })} />
        )}
        <CallAlerts controller={controller} state={state} />
        {state.voice && <CallBar controller={controller} ui={state.voice} {...(state.voice.peerId ? { peerName: nameFor(state, state.voice.peerId) } : {})} />}
        {state.error && (
          <p role="alert" className="error">
            {voiceErrorText(state.error)}
          </p>
        )}
        <p className={`status ${state.gateway}`}>{state.gateway === "ready" ? "Connected" : "Reconnecting…"}</p>
      </aside>

      <main className="content">
        {state.vaultProblem && <VaultProblem controller={controller} problem={state.vaultProblem} />}
        {state.historyMissing && !state.vaultProblem && (
          <div role="status" className="notice">
            <p>
              Messages from before this device was added are not here. They stay on your other devices, and new messages show up as normal.
              {state.storagePersisted === false && " Your browser may also clear what this device saves if it runs low on space."}
            </p>
            <button type="button" onClick={() => void controller.requestHistory()} disabled={!!state.transfer}>
              Get it from my other device
            </button>{" "}
            <button type="button" onClick={() => controller.dismissHistoryNotice()}>
              Got it
            </button>
          </div>
        )}
        <HistoryTransferPanel controller={controller} state={state} />
        <ErrorBoundary key={JSON.stringify(view)}>
          {view.kind === "channel" && (
            <ChannelView controller={controller} state={state} serverId={view.serverId} channelId={view.channelId} onGone={() => setView({ kind: "none" })} />
          )}
          {view.kind === "dm" && <DmView controller={controller} state={state} conversationId={view.conversationId} />}
          {view.kind === "settings" && <Settings controller={controller} state={state} />}
          {view.kind === "admin" && <ServerAdmin controller={controller} state={state} serverId={view.serverId} />}
          {view.kind === "none" && (server ? <PickAChannel /> : <Home controller={controller} state={state} onOpenSettings={() => setView({ kind: "settings" })} />)}
        </ErrorBoundary>
      </main>

      {!server && <PeoplePanel state={state} onOpen={(conversationId) => setView({ kind: "dm", conversationId })} />}
      {server && (
        <aside className="members">
          <MemberList
            controller={controller}
            state={state}
            serverId={server.server.id}
            onMessage={async (userId) => {
              const id = await controller.openDm(userId);
              if (id) {
                setServerId(null);
                setView({ kind: "dm", conversationId: id });
              }
            }}
          />
          <button
            onClick={async () => {
              const invite = await controller.createInvite(server.server.id);
              if (invite) prompt("Share this invite code", invite.code);
            }}
          >
            Invite people
          </button>
        </aside>
      )}
    </div>
  );
}

function ChannelList(props: {
  controller: Controller;
  serverId: string;
  state: AppState;
  view: View;
  onPick: (serverId: string, channelId: string) => void;
}) {
  const server = props.state.chat.servers[props.serverId]!;
  const text = sortedChannels(server, "text");
  const voice = sortedChannels(server, "voice");
  const anyChannel = text[0] ?? voice[0];
  const canManage = anyChannel
    ? props.controller.can(props.serverId, anyChannel.id, Permission.MANAGE_CHANNELS)
    : server.server.ownerId === props.state.chat.userId;
  return (
    <>
      <h3>Text</h3>
      <ul>
        {text.map((c) => (
          <li key={c.id}>
            <button
              className={props.view.kind === "channel" && props.view.channelId === c.id ? "active" : ""}
              onClick={() => props.onPick(props.serverId, c.id)}
            >
              # {c.name}
            </button>
          </li>
        ))}
      </ul>
      <h3>Voice</h3>
      <ul>
        {voice.map((c) => {
          const inCall = Object.values(server.voice).filter((v) => v.channelId === c.id);
          return (
            <li key={c.id}>
              <span className="voice">{c.name}</span>
              {inCall.length > 0 && <small> {inCall.length} in call</small>}
              {props.state.voice?.channelId === c.id ? (
                <button className="link" onClick={() => void props.controller.leaveVoice()}>
                  Leave
                </button>
              ) : (
                <button
                  className="link"
                  disabled={props.state.voice !== null || !props.controller.can(props.serverId, c.id, Permission.CONNECT_VOICE)}
                  onClick={() => void props.controller.joinVoice(props.serverId, c.id)}
                >
                  Join
                </button>
              )}
              <VoiceParticipants
                voice={server.voice}
                channelId={c.id}
                me={props.state.chat.userId}
                nameOf={(id) => nameFor(props.state, id, props.serverId)}
                moderate={props.controller.canServer(props.serverId, Permission.MUTE_MEMBERS) ? { controller: props.controller, serverId: props.serverId } : undefined}
              />
            </li>
          );
        })}
      </ul>
      {canManage && (
        <button
          onClick={() => {
            const name = prompt("Channel name");
            if (name) void props.controller.createChannel(props.serverId, name, "text");
          }}
        >
          Add text channel
        </button>
      )}
      {canManage && (
        <button
          onClick={() => {
            const name = prompt("Voice channel name");
            if (name) void props.controller.createChannel(props.serverId, name, "voice");
          }}
        >
          Add voice channel
        </button>
      )}
    </>
  );
}

function ChannelView({ controller, state, serverId, channelId, onGone }: { controller: Controller; state: AppState; serverId: string; channelId: string; onGone: () => void }) {
  const [editing, setEditing] = useState<{ id: string; text: string } | null>(null);
  const channel = state.chat.servers[serverId]?.channels[channelId];
  const messages = state.chat.messages[channelId] ?? [];
  const typing = typingUsers(state.chat, channelId, Date.now());
  const canSend = controller.can(serverId, channelId, Permission.SEND_MESSAGES);
  const canModerate = controller.can(serverId, channelId, Permission.MANAGE_MESSAGES);
  const me = state.chat.userId;
  const bottom = useRef<HTMLDivElement>(null);
  // Braces matter: an arrow returning scrollIntoView's result would hand React a non-function cleanup.
  useEffect(() => {
    bottom.current?.scrollIntoView?.({ block: "end" });
  }, [messages.length]);
  if (!channel) return <p className="empty">This channel is gone.</p>;

  return (
    <>
      <header>
        <h2># {channel.name}</h2>
        <ChannelActions controller={controller} serverId={serverId} channelId={channelId} name={channel.name} onGone={onGone} />
      </header>
      <ol className="messages">
        {messages.map((m) => {
          const payload = state.plaintext[m.id];
          if (state.blocks.includes(m.authorId)) {
            return (
              <li key={m.id} className="blocked">
                <small>Message from someone you blocked</small>
              </li>
            );
          }
          return (
            <li key={m.id}>
              <b>{nameFor(state, m.authorId, serverId)}</b> <time>{new Date(m.createdAt).toLocaleTimeString()}</time>
              {m.editedAt !== null && <small> (edited)</small>}
              {editing?.id === m.id ? (
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    void controller.editMessage(serverId, channelId, m.id, editing.text).then(() => setEditing(null));
                  }}
                >
                  <input aria-label="Edit message" autoFocus value={editing.text} onChange={(e) => setEditing({ id: m.id, text: e.target.value })} />{" "}
                  <button>Save</button>{" "}
                  <button type="button" onClick={() => setEditing(null)}>
                    Cancel
                  </button>
                </form>
              ) : (
                (!payload || payload.text !== "") && <p className={payload ? "" : "locked"}>{payload ? payload.text : "This device cannot read this message."}</p>
              )}
              {m.authorId === me && payload && editing?.id !== m.id && (
                <button className="link" onClick={() => setEditing({ id: m.id, text: payload.text })}>
                  Edit
                </button>
              )}
              {payload && payload.attachments.length > 0 && <Attachments controller={controller} list={payload.attachments} />}
              {(m.authorId === me || canModerate) && (
                <button className="link" onClick={() => void controller.deleteMessage(serverId, channelId, m.id)}>
                  Delete
                </button>
              )}
              {m.authorId !== me && payload && <ReportButton controller={controller} serverId={serverId} channelId={channelId} message={m} text={payload.text} />}
            </li>
          );
        })}
        <div ref={bottom} />
      </ol>
      {typing.length > 0 && <p className="typing">{typing.map((id) => nameFor(state, id, serverId)).join(", ")} typing…</p>}
      <Composer
        disabled={!canSend}
        placeholder={canSend ? `Message #${channel.name}` : "You cannot send messages here"}
        onTyping={() => void controller.sendTyping(serverId, channelId)}
        onSend={(text, attachments) => controller.sendMessage(serverId, channelId, text, attachments)}
        {...(controller.can(serverId, channelId, Permission.ATTACH_FILES) ? { onAttach: (file: File) => attachFile(controller, serverId, channelId, file) } : {})}
      />
    </>
  );
}

function DmList({ controller, state, view, onOpen }: { controller: Controller; state: AppState; view: View; onOpen: (id: string) => void }) {
  const [requests, setRequests] = useState<schemas.MessageRequest[]>([]);
  useEffect(() => {
    controller.messageRequests().then(setRequests, () => setRequests([]));
  }, [controller, state.phase]);
  async function answer(r: schemas.MessageRequest, accept: boolean) {
    await (accept ? controller.acceptRequest(r) : controller.declineRequest(r));
    setRequests((list) => list.filter((x) => x.conversationId !== r.conversationId));
  }
  return (
    <>
      {requests.length > 0 && (
        <>
          <h2>Message requests</h2>
          <ul>
            {requests.map((r) => (
              <li key={r.conversationId}>
                {nameFor(state, r.from)} wants to message you{" "}
                <button onClick={() => void answer(r, true)}>Accept</button> <button onClick={() => void answer(r, false)}>Decline</button>
              </li>
            ))}
          </ul>
        </>
      )}
      <h2>Direct messages</h2>
      <ul>
        {Object.values(state.dms)
          .filter((d) => !state.blocks.includes(d.peerId))
          .map((d) => (
          <li key={d.conversationId}>
            <button className={view.kind === "dm" && view.conversationId === d.conversationId ? "active" : ""} onClick={() => onOpen(d.conversationId)}>
              {nameFor(state, d.peerId)}
            </button>
          </li>
        ))}
      </ul>
      <p className="hint">Open a server and choose Message next to someone to start a private conversation.</p>
      <details className="explainer">
        <summary>How your messages are stored</summary>
        <p className="hint">
          Encrypted conversations are stored only on this device. On a private device, signing out keeps them here and they come back when you sign in again with your
          passkey. On a shared device, signing out erases them. You can change this, or erase them now, in Privacy. Erased messages cannot be recovered, and a new
          device never sees old messages.
        </p>
      </details>
    </>
  );
}

function DmView({ controller, state, conversationId }: { controller: Controller; state: AppState; conversationId: string }) {
  const dm = state.dms[conversationId];
  if (!dm) return <p className="empty">Loading…</p>;
  if (state.blocks.includes(dm.peerId)) {
    return (
      <p className="empty">
        You blocked {nameFor(state, dm.peerId)}. Their messages are hidden.{" "}
        <button onClick={() => void controller.unblockUser(dm.peerId)}>Unblock</button>
      </p>
    );
  }
  return (
    <>
      <header className="with-action">
        <h2>{nameFor(state, dm.peerId)}</h2>
        {dm.peerId !== "" && (
          <button
            className="link"
            onClick={() => {
              if (confirm(`Block ${nameFor(state, dm.peerId)}? They are not told. You will not get new DMs or requests from each other, and their messages are hidden for you.`)) {
                void controller.blockUser(dm.peerId);
              }
            }}
          >
            Block
          </button>
        )}
        <button disabled={state.voice !== null || dm.peerId === ""} onClick={() => void controller.callUser(dm.peerId)}>
          Call
        </button>
      </header>
      <ol className="messages">
        {dm.messages.map((m) => (
          <li key={m.seq}>
            <b>{nameFor(state, m.senderId)}</b> <time>{new Date(m.createdAt).toLocaleTimeString()}</time>
            <p>{m.payload.text}</p>
          </li>
        ))}
      </ol>
      <Composer placeholder="Message" onSend={(text) => controller.sendDm(conversationId, text)} />
    </>
  );
}

function Composer(props: {
  disabled?: boolean;
  placeholder: string;
  onSend: (text: string, attachments: Attachment[]) => Promise<void>;
  onTyping?: () => void;
  /** Encrypt and upload one file. Without it there is no attach button. */
  onAttach?: (file: File) => Promise<Attachment | undefined>;
}) {
  const [text, setText] = useState("");
  const [files, setFiles] = useState<Attachment[]>([]);
  const [uploading, setUploading] = useState(0);
  const [problem, setProblem] = useState<string | null>(null);
  const lastTyping = useRef(0);
  const picker = useRef<HTMLInputElement>(null);
  const disabled = props.disabled ?? false;

  async function pick(list: FileList | null) {
    if (!list || !props.onAttach) return;
    setProblem(null);
    let count = files.length;
    for (const file of Array.from(list)) {
      if (count >= MAX_ATTACHMENTS) {
        setProblem(`At most ${MAX_ATTACHMENTS} files per message.`);
        break;
      }
      setUploading((n) => n + 1);
      const done = await props.onAttach(file);
      setUploading((n) => n - 1);
      if (done) {
        count++;
        setFiles((f) => [...f, done]);
      } else setProblem(`Could not upload ${file.name}. Files can be up to 25 MB.`);
    }
    if (picker.current) picker.current.value = "";
  }

  return (
    <form
      className="composer"
      onSubmit={(e) => {
        e.preventDefault();
        const t = text;
        const attached = files;
        setText("");
        setFiles([]);
        void props.onSend(t, attached);
      }}
    >
      {(files.length > 0 || uploading > 0 || problem) && (
        <div className="pending-files">
          {files.map((f) => (
            <span key={f.id} className="chip">
              <span className="file-name">{f.name}</span>
              <button type="button" className="link" aria-label={`Remove ${f.name}`} onClick={() => setFiles((list) => list.filter((x) => x.id !== f.id))}>
                ×
              </button>
            </span>
          ))}
          {uploading > 0 && <small>Encrypting and uploading…</small>}
          {problem && (
            <small role="alert" className="error">
              {problem}
            </small>
          )}
        </div>
      )}
      {props.onAttach && (
        <>
          <input ref={picker} type="file" multiple hidden aria-label="Choose files to attach" onChange={(e) => void pick(e.target.files)} />
          <button type="button" disabled={disabled || uploading > 0} title="Attach file" onClick={() => picker.current?.click()}>
            Attach file
          </button>
        </>
      )}
      <input
        disabled={disabled}
        value={text}
        placeholder={props.placeholder}
        maxLength={8000}
        onChange={(e) => {
          setText(e.target.value);
          const now = Date.now();
          if (props.onTyping && now - lastTyping.current > 5000) {
            lastTyping.current = now;
            props.onTyping();
          }
        }}
      />
      <button disabled={disabled || uploading > 0 || (text.trim() === "" && files.length === 0)}>Send</button>
    </form>
  );
}


function HistoryTransferPanel({ controller, state }: { controller: Controller; state: AppState }) {
  const t = state.transfer;
  if (!t) {
    const next = state.transferRequests[0];
    if (!next) return null;
    return (
      <div role="status" className="notice">
        <p>Another device on your account is asking for your message history. Only accept if that is you, on a device you are holding.</p>
        <button type="button" onClick={() => void controller.acceptHistoryRequest(next.id)}>
          Send my history
        </button>
      </div>
    );
  }
  const cancel = (label: string) => (
    <button type="button" onClick={() => void controller.cancelHistoryTransfer()}>
      {label}
    </button>
  );
  if (t.step === "failed") {
    const why =
      t.problem === "keys_do_not_match"
        ? "The devices could not agree a safe connection, so nothing was sent. Someone may be interfering."
        : t.problem === "history_too_large"
          ? "The history was too big to send."
          : t.problem === "transfer_ended"
            ? "The request ran out of time or was cancelled."
            : "The history could not be moved.";
    return (
      <div role="alert" className="error">
        <p>{why}</p>
        <button type="button" onClick={() => controller.dismissHistoryTransfer()}>
          Close
        </button>
      </div>
    );
  }
  if (t.step === "done") {
    return (
      <div role="status" className="notice">
        <p>{t.role === "new" ? "Your message history has arrived on this device." : "Your history was sent to your other device."}</p>
        <button type="button" onClick={() => controller.dismissHistoryTransfer()}>
          Close
        </button>
      </div>
    );
  }
  if (t.step === "verify") {
    return (
      <div role="status" className="notice">
        <p>
          Check code: <strong>{t.code}</strong>
        </p>
        {t.role === "old" ? (
          <>
            <p>Does the other device show the same code? Only send if it does.</p>
            <button type="button" onClick={() => void controller.confirmHistoryTransfer()}>
              Same code, send
            </button>{" "}
            {cancel("Different, stop")}
          </>
        ) : (
          <>
            <p>Your other device will ask you to compare this code. If it shows a different one, stop.</p>
            {cancel("Stop")}
          </>
        )}
      </div>
    );
  }
  return (
    <div role="status" className="notice">
      <p>{t.step === "working" ? "Moving history…" : t.role === "new" ? "Waiting for your other device. Open Bastion there and choose Send my history." : "Waiting for the other device."}</p>
      {cancel("Cancel")}
    </div>
  );
}

function VaultProblem({ controller, problem }: { controller: Controller; problem: "unreadable" | "unsupported_version" }) {
  const why =
    problem === "unsupported_version"
      ? "The saved history on this device was made by a different version of Bastion."
      : "The saved history on this device could not be opened.";
  return (
    <div role="alert" className="error">
      <p>
        {why} It has not been changed or deleted. Until it opens, this device cannot read or send encrypted messages.
      </p>
      <button type="button" onClick={() => void controller.retryVault()}>
        Try again
      </button>{" "}
      <button
        type="button"
        onClick={() => {
          if (window.confirm("Carry on without the old history? It will be kept as a backup on this device, but will not show up in your chats.")) void controller.startFresh();
        }}
      >
        Carry on without it
      </button>
    </div>
  );
}
