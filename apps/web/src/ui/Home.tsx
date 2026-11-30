import type { AppState, Controller } from "../lib/controller.js";
import { nameFor } from "../lib/names.js";

/** Grey placeholder rows that stand in for people until there are some. Hidden from screen readers. */
function SkeletonRows({ count }: { count: number }) {
  return (
    <ul className="skeleton" aria-hidden="true">
      {Array.from({ length: count }, (_, i) => (
        <li key={i}>
          <span className="avatar" />
          <span className="lines">
            <span className="bar" style={{ width: `${70 - i * 12}%` }} />
            <span className="bar short" />
          </span>
        </li>
      ))}
    </ul>
  );
}

function Avatar({ name }: { name: string }) {
  return (
    <span className="avatar filled" aria-hidden="true">
      {name.slice(0, 1).toUpperCase()}
    </span>
  );
}

/** People you talk to, newest first. Empty until you have a conversation. */
function recentPeople(state: AppState) {
  return Object.values(state.dms).filter((d) => d.peerId && !state.blocks.includes(d.peerId));
}

/** Right-hand panel on the DM home: the people you message, or a quiet placeholder. */
export function PeoplePanel({ state, onOpen }: { state: AppState; onOpen: (conversationId: string) => void }) {
  const people = recentPeople(state);
  return (
    <aside className="members people" aria-label="People">
      <h3>People</h3>
      {people.length === 0 ? (
        <>
          <SkeletonRows count={4} />
          <p className="hint">People you message will show up here.</p>
        </>
      ) : (
        <ul className="people-list">
          {people.map((d) => (
            <li key={d.conversationId}>
              <button className="person" onClick={() => onOpen(d.conversationId)}>
                <Avatar name={nameFor(state, d.peerId)} />
                <span>{nameFor(state, d.peerId)}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </aside>
  );
}

/** The main area on the DM home, before anything is open. */
export function Home({ controller, state, onOpenSettings }: { controller: Controller; state: AppState; onOpenSettings: () => void }) {
  const me = state.chat.userId;
  const hasName = me ? state.profiles[me] !== undefined : false;
  return (
    <section className="home">
      <h1>{hasName && me ? `Welcome back, ${nameFor(state, me)}` : "Welcome to Bastion"}</h1>
      <p className="lead">Private conversations, in servers or one to one. Pick something on the left, or start here.</p>
      <div className="cards">
        <button
          className="card"
          onClick={() => {
            const name = prompt("Server name");
            if (name) void controller.createServer(name);
          }}
        >
          <strong>Create a server</strong>
          <span>A place for your people, with text and voice channels.</span>
        </button>
        <button
          className="card"
          onClick={() => {
            const code = prompt("Invite code");
            if (code) void controller.joinInvite(code.trim());
          }}
        >
          <strong>Join with an invite</strong>
          <span>Got a code from a friend? Paste it in.</span>
        </button>
        <button className="card" onClick={onOpenSettings}>
          <strong>{hasName ? "Your names and privacy" : "Choose your name"}</strong>
          <span>{hasName ? "Names, devices, blocked people and your data." : "Pick a username and a display name people will see."}</span>
        </button>
      </div>
    </section>
  );
}

/** Shown when a server is open but no channel is. */
export function PickAChannel() {
  return (
    <section className="home quiet">
      <SkeletonRows count={3} />
      <p className="lead">Pick a channel on the left to read and write messages.</p>
    </section>
  );
}
