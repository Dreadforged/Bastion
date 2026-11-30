import { newId, Permission, computePermissions, EventPayloads, schemas, type EventName, type ReadyPayload } from "@bastion/shared";
import type { CallOptions, QualityTier } from "../voice/call.js";
import { VoiceService, type VoiceUi } from "../voice/service.js";
import { AuthClient } from "./auth.js";
import type { DeviceKind, DevicePrefs } from "./device.js";
import { decodeBundle, E2ee, type DecryptedMessage, type MlsClient, type PersistedMeta } from "./e2ee.js";
import { Gateway, type GatewayOptions, type GatewayStatus } from "./gateway.js";
import { downloadAttachment, uploadChannelFile, type Attachment } from "./attachments.js";
import { Api, ApiError, newIdempotencyKey } from "./http.js";
import { buildChatExport, type ChatExport } from "./privacy.js";
import { gateFor, type Gate } from "./safety.js";
import { applyEvent, applyReady, emptyState, mergeHistory, type ChatState } from "./store.js";
import type { StateVault } from "./vault.js";
import { HistoryTransfer, type TransferRequest, type TransferUi } from "./transfer.js";

export type Phase = "signed-out" | "safety-gate" | "connecting" | "ready";

export interface DirectChat {
  conversationId: string;
  peerId: string;
  messages: DecryptedMessage[];
}

export interface AppState {
  phase: Phase;
  /** Set while phase is "safety-gate": what the person has to deal with before the app opens. */
  gate: Gate | null;
  gateway: GatewayStatus;
  chat: ChatState;
  /** Decrypted channel messages by message id; null means this device can't read it. */
  plaintext: Record<string, schemas.MessagePayload | null>;
  dms: Record<string, DirectChat>;
  /** Names of people seen so far, by user id. People who never chose a name are absent. */
  profiles: Record<string, schemas.Profile>;
  /** People you have blocked. Their messages are hidden on this device. */
  blocks: string[];
  /** The call this device is in (voice channel or DM), if any. */
  voice: VoiceUi | null;
  /** DM calls ringing for this person that nobody has answered. */
  incomingCalls: schemas.DmCall[];
  /** Something about a call worth showing: a stable code, not a sentence. Cleared by dismissCallNotice. */
  callNotice: string | null;
  /**
   * Set when this device's saved encrypted history could not be opened. It is left
   * untouched; the UI should say so and offer `retryVault` or `startFresh`.
   */
  vaultProblem: "unreadable" | "unsupported_version" | null;
  /**
   * True when this device starts with no saved history although the account has other
   * devices: messages from before it was added are not here. Cleared by dismissHistoryNotice.
   */
  historyMissing: boolean;
  /** Moving history between this person's devices: this device's part in it, if one is under way. */
  transfer: TransferUi | null;
  /** Other devices of this person asking for history, not yet accepted. */
  transferRequests: TransferRequest[];
  /** Whether the browser agreed to keep this device's saved history. null until asked. */
  storagePersisted: boolean | null;
  /** Last error to show, cleared by the next action. */
  error: string | null;
}

export interface ControllerOptions {
  api: Api;
  auth: AuthClient;
  /** Builds this device's MLS client once the user and device ids are known; `saved` is its stored state, if any. */
  createMls: (userId: string, deviceId: string, saved: Uint8Array | null) => MlsClient | Promise<MlsClient>;
  /** Encrypted storage for MLS state. Without it, state lives in memory only. */
  vault?: StateVault;
  /** Asks the browser to keep saved history from being evicted. Resolves to whether it will. */
  persistStorage?: () => Promise<boolean>;
  /** Private or shared device. Without it every device counts as private and nobody is asked. */
  devicePrefs?: DevicePrefs;
  /** LiveKit room factory for voice. Without it voice and calls are unavailable. */
  voiceRoom?: Pick<CallOptions, "createRoom" | "createSink" | "e2eeSupported">;
  gatewayUrl: string;
  /** fetch for storage uploads and downloads. These never carry our access token. */
  uploadFetch?: (input: string, init?: RequestInit) => Promise<Response>;
  createSocket?: GatewayOptions["createSocket"];
}

/**
 * Wires the API, gateway, store and encryption together and exposes one
 * observable state for the UI. All actions return after state has updated.
 */
export class Controller {
  private state: AppState = {
    phase: "signed-out",
    gate: null,
    gateway: "idle",
    chat: emptyState,
    plaintext: {},
    dms: {},
    profiles: {},
    blocks: [],
    voice: null,
    incomingCalls: [],
    callNotice: null,
    vaultProblem: null,
    historyMissing: false,
    transfer: null,
    transferRequests: [],
    storagePersisted: null,
    error: null,
  };
  private listeners = new Set<() => void>();
  private gateway: Gateway | null = null;
  private e2ee: E2ee | null = null;
  private deviceId: string | null = null;
  /** The account has other devices besides this one. */
  private hasOtherDevices = false;
  /** Where this device's encrypted state lives in the vault, once the user is known. */
  private vaultId: string | null = null;
  private pendingE2ee: { userId: string; deviceId: string } | null = null;
  private voiceService: VoiceService | null = null;
  private ringTimer: ReturnType<typeof setTimeout> | null = null;
  private history: HistoryTransfer | null = null;
  private historyTimer: ReturnType<typeof setInterval> | null = null;
  private historyTicks = 0;
  /** What each conversation turned out to be, so a call group is never shown as a chat. */
  private readonly convInfo = new Map<string, { kind: schemas.ConversationKind; peerId: string | null }>();

  constructor(private readonly o: ControllerOptions) {}

  // ---------------------------------------------------------------- state

  getState = (): AppState => this.state;

  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };

  private set(patch: Partial<AppState> | ((s: AppState) => Partial<AppState>)) {
    const next = typeof patch === "function" ? patch(this.state) : patch;
    this.state = { ...this.state, ...next };
    for (const l of this.listeners) l();
  }

  private async guard<T>(fn: () => Promise<T>): Promise<T | undefined> {
    this.set({ error: null });
    try {
      return await fn();
    } catch (err) {
      this.set({ error: err instanceof Error ? err.message : "something_went_wrong" });
      return undefined;
    }
  }

  // ---------------------------------------------------------------- session

  /** Open the gateway if there is a saved session. */
  async start(): Promise<void> {
    if (!this.o.api.tokens) return;
    await this.connect();
  }

  /** Call after a passkey sign-in or registration has stored tokens. */
  async connect(): Promise<void> {
    this.set({ phase: "connecting", gate: null });
    let gate: Gate | null;
    try {
      gate = gateFor(await this.o.api.get<schemas.AccountSafety>("/account/safety"));
    } catch (err) {
      // A blocked account fails at the token check; anything else is a failed load. Either way, no app.
      await this.reset(false);
      this.set({ error: err instanceof ApiError ? err.code : "something_went_wrong" });
      return;
    }
    if (gate?.kind === "blocked") {
      await this.reset(false);
      this.set({ error: "account_blocked" });
      return;
    }
    if (gate) {
      this.set({ phase: "safety-gate", gate });
      return;
    }
    await this.proceed();
  }

  /** The last step before the app opens: ask once whether this is a private or shared device. */
  private async proceed(): Promise<void> {
    if (this.o.devicePrefs && this.o.devicePrefs.load() === null) {
      this.set({ phase: "safety-gate", gate: { kind: "device" } });
      return;
    }
    await this.openGateway();
  }

  /** Answer the "private or shared device?" question and carry on. */
  async chooseDevice(kind: DeviceKind): Promise<void> {
    this.o.devicePrefs?.save(kind);
    if (this.state.gate?.kind === "device") await this.openGateway();
  }

  /** What this browser is set to; private if nobody has been asked. */
  deviceKind(): DeviceKind {
    return this.o.devicePrefs?.load() ?? "private";
  }

  setDeviceKind(kind: DeviceKind): void {
    this.o.devicePrefs?.save(kind);
    this.set({});
  }

  /** Age declaration for the sign-up gate. The server keeps only the band. */
  async declareAge(birthYear: number, birthMonth: number, country?: string): Promise<void> {
    this.set({ error: null });
    try {
      const safety = await this.o.api.put<schemas.AccountSafety>("/account/age", { birthYear, birthMonth, ...(country ? { country } : {}) });
      await this.afterGate(safety);
    } catch (err) {
      if (err instanceof ApiError && err.code === "underage") {
        await this.reset(false);
        this.set({ error: "underage" });
        return;
      }
      if (err instanceof ApiError && err.code === "already_declared") {
        await this.afterGate(await this.o.api.get<schemas.AccountSafety>("/account/safety"));
        return;
      }
      this.set({ error: err instanceof Error ? err.message : "something_went_wrong" });
    }
  }

  /** Accept every outstanding document at the version shown. */
  async acceptTerms(): Promise<void> {
    this.set({ error: null });
    try {
      const gate = this.state.gate;
      if (gate?.kind !== "terms") return;
      let safety: schemas.AccountSafety | undefined;
      for (const d of gate.outstanding) safety = await this.o.api.post<schemas.AccountSafety>("/account/terms", d);
      if (safety) await this.afterGate(safety);
    } catch (err) {
      this.set({ error: err instanceof Error ? err.message : "something_went_wrong" });
    }
  }

  private async afterGate(safety: schemas.AccountSafety): Promise<void> {
    const gate = gateFor(safety);
    if (gate?.kind === "blocked") {
      // Our decision, not the person's: never erase anything for it.
      await this.endSession(false);
      this.set({ error: "account_blocked" });
    } else if (gate) this.set({ gate });
    else await this.proceed();
  }

  private async openGateway(): Promise<void> {
    this.set({ phase: "connecting", gate: null });
    const devices = await this.o.auth.devices();
    this.deviceId = devices.find((d) => d.current)?.id ?? null;
    this.hasOtherDevices = devices.some((d) => !d.current);
    this.gateway?.close();
    const wsUrl = this.o.gatewayUrl;
    this.gateway = new Gateway(
      {
        url: wsUrl,
        token: () => this.o.api.accessToken(),
        ...(this.o.createSocket ? { createSocket: this.o.createSocket } : {}),
      },
      {
        onReady: (ready) => void this.onReady(ready),
        onEvent: (name, data) => this.onEvent(name, data),
        onStatus: (gateway) => {
          this.set({ gateway });
          // The server ended our session (sign-out elsewhere, device revoked).
          if (gateway === "ended" && this.state.phase !== "signed-out") void this.reset(false);
        },
      },
    );
    this.gateway.start();
  }

  private async onReady(ready: ReadyPayload) {
    this.set((s) => ({ phase: "ready", chat: applyReady(s.chat, ready) }));
    void this.loadBlocks();
    if (!this.e2ee && this.deviceId) {
      this.vaultId = `${ready.userId}/${this.deviceId}`;
      this.pendingE2ee = { userId: ready.userId, deviceId: this.deviceId };
      await this.startE2ee(false);
    }
  }

  /**
   * Bring up this device's encryption from the vault. If saved state exists but can't
   * be read (damaged, or written by another version), nothing is started and nothing
   * is written: the old data stays exactly as it is and `vaultProblem` tells the UI.
   * Only `startFresh` may go on without it, and it backs the old data up first.
   */
  private async startE2ee(fresh: boolean): Promise<void> {
    const pending = this.pendingE2ee;
    const vaultId = this.vaultId;
    if (!pending || !vaultId || this.e2ee) return;
    const { userId, deviceId } = pending;
    const vault = this.o.vault;
    let saved: { mls: Uint8Array; meta: PersistedMeta } | null = null;
    if (vault && !fresh) {
      try {
        const raw = await vault.load(vaultId);
        saved = raw ? decodeBundle(raw) : null;
      } catch (err) {
        this.set({ vaultProblem: err instanceof Error && err.message === "bundle_unsupported" ? "unsupported_version" : "unreadable" });
        return;
      }
    }
    let mls: MlsClient;
    try {
      mls = await this.o.createMls(userId, deviceId, saved?.mls ?? null);
    } catch (err) {
      if (!saved) throw err;
      // The saved state would not open. Keep it; do not replace it with a blank one.
      this.set({ vaultProblem: "unreadable" });
      return;
    }
    // Signed out while loading: do not bring anything back.
    if (this.state.phase === "signed-out") return;
    this.set({ vaultProblem: null, historyMissing: !saved && !!vault && this.hasOtherDevices });
    if (vault && this.o.persistStorage) void this.o.persistStorage().then((ok) => this.set({ storagePersisted: ok }), () => this.set({ storagePersisted: false }));
    this.e2ee = new E2ee({
      api: this.o.api,
      userId,
      deviceId,
      mls,
      ...(saved ? { restored: saved.meta } : {}),
      ...(vault ? { persist: (bundle: Uint8Array) => vault.save(vaultId, bundle) } : {}),
      onPersistError: () => this.set({ error: "could_not_save_encryption_state" }),
    });
    this.voiceService = this.makeVoice(this.e2ee);
    this.startHistoryTransfer();
    await this.guard(() => this.e2ee!.publishKeys());
    // A reload starts with no chats on screen: bring back the DMs whose history this device kept.
    for (const id of this.e2ee.loggedConversations()) void this.onConversationUpdate(id);
  }

  /** Wire up history transfer and its polling: quick while one is running, slow otherwise (to see if another device asks). */
  private startHistoryTransfer(): void {
    const e2ee = this.e2ee;
    if (!e2ee) return;
    const history = new HistoryTransfer({
      api: this.o.api,
      e2ee: () => this.e2ee,
      onChange: (transfer, transferRequests) => this.set({ transfer, transferRequests }),
      onImported: (ids) => {
        this.set({ historyMissing: false });
        for (const id of ids) void this.onConversationUpdate(id);
      },
    });
    this.history = history;
    if (this.historyTimer) clearInterval(this.historyTimer);
    this.historyTicks = 0;
    this.historyTimer = setInterval(() => {
      this.historyTicks++;
      if (history.active) void history.tick();
      else if (this.hasOtherDevices && this.historyTicks % 7 === 0) void history.checkRequests().catch(() => undefined);
      // On an account with one device so far, look now and then for a newly added one.
      else if (!this.hasOtherDevices && this.historyTicks % 20 === 0) {
        void this.o.auth.devices().then((d) => void (this.hasOtherDevices = d.some((x) => !x.current)), () => undefined);
      }
    }, 3000);
  }

  /** New device: ask the person's other devices to send their history. */
  requestHistory() {
    return this.guard(() => this.history!.start());
  }

  /** Other device: help a request. The person then compares a code and confirms. */
  acceptHistoryRequest(id: string) {
    return this.guard(() => this.history!.accept(id));
  }

  confirmHistoryTransfer() {
    return this.guard(() => this.history!.confirm());
  }

  cancelHistoryTransfer() {
    return this.guard(() => this.history!.cancel());
  }

  dismissHistoryTransfer(): void {
    this.history?.dismiss();
  }

  dismissHistoryNotice(): void {
    this.set({ historyMissing: false });
  }

  /** Try the saved history again (after a refresh, or if the problem was temporary). */
  async retryVault(): Promise<void> {
    if (!this.state.vaultProblem) return;
    this.set({ vaultProblem: null, error: null });
    await this.startE2ee(false);
  }

  /**
   * The person chose to carry on without the history that would not open. Their old
   * data is copied to a backup slot first and only then can a new state be written.
   * If the backup fails, nothing changes.
   */
  async startFresh(): Promise<void> {
    if (!this.state.vaultProblem || !this.vaultId) return;
    try {
      await this.o.vault?.backup(this.vaultId);
    } catch {
      this.set({ error: "could_not_back_up_device_data" });
      return;
    }
    this.set({ vaultProblem: null, error: null });
    await this.startE2ee(true);
  }

  private makeVoice(e2ee: E2ee): VoiceService | null {
    const room = this.o.voiceRoom;
    if (!room) return null;
    return new VoiceService(
      {
        api: this.o.api,
        mls: () => e2ee.voice(),
        sync: (id) => e2ee.syncGroup(id),
        groupIdOf: (id) => e2ee.groupIdOf(id),
        channelConversation: (channelId) => e2ee.channelConversation(channelId),
        openChannel: async (serverId, channelId) => {
          const members = Object.keys(this.state.chat.servers[serverId]?.members ?? {});
          await e2ee.openChannel(serverId, channelId, members);
        },
        openDm: async (peerId) => {
          const conv = await e2ee.openDm(peerId);
          await this.syncDm(conv.id, peerId);
          return conv.id;
        },
        markCallGroup: (id) => {
          e2ee.markCallGroup(id);
          this.convInfo.set(id, { kind: "group", peerId: null });
        },
        room,
        onChange: (voice) => this.set({ voice }),
        onNotice: (code) => this.set({ callNotice: code || null }),
      },
      () => this.state.chat.userId,
    );
  }

  private onEvent(name: EventName, data: unknown) {
    this.set((s) => ({ chat: applyEvent(s.chat, name, data) }));
    if (name === "MESSAGE_CREATE" || name === "MESSAGE_UPDATE") {
      const parsed = (data as schemas.Message | undefined)?.id ? (data as schemas.Message) : null;
      if (parsed) void this.decrypt([parsed], name === "MESSAGE_UPDATE");
    } else if (name === "CONVERSATION_UPDATE") {
      const id = (data as { conversationId: string }).conversationId;
      void this.voiceService?.handleConversationUpdate(id).catch(() => undefined);
      void this.onConversationUpdate(id);
    } else if (name === "CALL_UPDATE") {
      const call = EventPayloads.CALL_UPDATE.safeParse(data);
      if (call.success && this.voiceService) {
        this.voiceService.handleCallUpdate(call.data);
        this.refreshRinging();
      }
    }
  }

  /** What a conversation is. DMs become chats; a call group and channel groups are only kept in step. */
  private async onConversationUpdate(id: string): Promise<void> {
    if (!this.e2ee) return;
    let info = this.convInfo.get(id);
    if (!info && this.state.dms[id]) info = { kind: "dm", peerId: this.state.dms[id]!.peerId };
    if (!info) {
      try {
        const conv = await this.o.api.get<schemas.Conversation>("/conversations/" + id);
        const me = this.state.chat.userId;
        info = { kind: conv.kind, peerId: conv.kind === "dm" ? (conv.members.find((m) => m.userId !== me)?.userId ?? null) : null };
        this.convInfo.set(id, info);
      } catch {
        return;
      }
    }
    if (info.kind === "dm") await this.syncDm(id, info.peerId ?? undefined);
    // A call group is synced when the call is joined; a channel group, so its epochs stay current.
    else if (info.kind === "channel") await this.e2ee.syncGroup(id).catch(() => undefined);
  }

  /** Keep the incoming call list in step, and drop each ring when it runs out. */
  private refreshRinging(): void {
    const ringing = this.voiceService?.ringing() ?? [];
    this.set({ incomingCalls: ringing });
    if (this.ringTimer) clearTimeout(this.ringTimer);
    this.ringTimer = null;
    const next = Math.min(...ringing.map((c) => c.ringExpiresAt));
    if (Number.isFinite(next)) this.ringTimer = setTimeout(() => this.refreshRinging(), Math.max(0, next - Date.now()) + 50);
  }

  /**
   * The person signed out. On a private device the encrypted history stays in the
   * vault and opens again when the same account signs in with the same passkey here.
   * On a shared device it is erased, because they said other people use this browser.
   */
  async signOut(): Promise<void> {
    // With no account known yet there is nothing of theirs to erase.
    await this.endSession(this.deviceKind() === "shared" && this.vaultId !== null);
  }

  /**
   * Sign out and delete this account's encrypted history and keys from this device.
   * Only ever called from an explicit, confirmed action. Past messages cannot be
   * read here again afterwards (there is no server copy to restore from).
   */
  async signOutAndErase(): Promise<void> {
    await this.endSession(true);
  }

  /**
   * The server ended our session (expired, revoked, signed out elsewhere, services
   * patched). That is never the person's choice, so it never erases anything, even
   * on a shared device.
   */
  async sessionEnded(): Promise<void> {
    await this.reset(false);
  }

  private async endSession(erase: boolean): Promise<void> {
    this.gateway?.close();
    await this.o.auth.signOut().catch(() => undefined);
    await this.reset(erase);
  }

  /**
   * Back to signed-out: drop in-memory state. `erase` also deletes the stored keys and
   * group state; without it they stay on the device, encrypted, for the next sign-in.
   */
  private async reset(erase: boolean): Promise<void> {
    this.gateway?.close();
    this.gateway = null;
    const e2ee = this.e2ee;
    this.e2ee = null;
    this.deviceId = null;
    const vaultId = this.vaultId;
    this.vaultId = null;
    this.pendingE2ee = null;
    const voice = this.voiceService;
    this.voiceService = null;
    if (this.ringTimer) clearTimeout(this.ringTimer);
    this.ringTimer = null;
    if (this.historyTimer) clearInterval(this.historyTimer);
    this.historyTimer = null;
    this.history = null;
    this.convInfo.clear();
    this.set({ phase: "signed-out", gate: null, chat: emptyState, plaintext: {}, dms: {}, profiles: {}, blocks: [], voice: null, incomingCalls: [], callNotice: null, vaultProblem: null, historyMissing: false, transfer: null, transferRequests: [], gateway: "idle" });
    await voice?.reset();
    // Let queued saves land first, otherwise one could write state back after an erase.
    await e2ee?.close();
    if (!erase || !this.o.vault) return;
    try {
      // Only this account's state. If we never got as far as knowing it, erase everything here.
      await (vaultId ? this.o.vault.remove(vaultId) : this.o.vault.clear());
    } catch {
      this.set({ error: "could_not_erase_device_data" });
    }
  }

  // ---------------------------------------------------------------- servers and channels

  createServer(name: string) {
    return this.guard(() => this.o.api.post<schemas.Server>("/servers", { name }, { idempotencyKey: newIdempotencyKey() }));
  }

  previewInvite(code: string) {
    return this.guard(() => this.o.api.get<schemas.InvitePreview>(`/invites/${code}`));
  }

  joinInvite(code: string) {
    return this.guard(() => this.o.api.post(`/invites/${code}`));
  }

  createChannel(serverId: string, name: string, kind: "text" | "voice") {
    return this.guard(() => this.o.api.post(`/servers/${serverId}/channels`, { name, kind }));
  }

  /** Needs the Administrator permission. */
  renameServer(serverId: string, name: string) {
    return this.guard(() => this.o.api.patch(`/servers/${serverId}`, { name }));
  }

  /** Owner only. Deletes the server and everything in it for everyone. */
  deleteServer(serverId: string) {
    return this.guard(() => this.o.api.delete(`/servers/${serverId}`));
  }

  /** Leave a server you do not own. */
  leaveServer(serverId: string) {
    return this.guard(() => this.o.api.delete(`/servers/${serverId}/members/@me`, {}));
  }

  /** Needs Manage Channels. */
  renameChannel(serverId: string, channelId: string, name: string) {
    return this.guard(() => this.o.api.patch(`/servers/${serverId}/channels/${channelId}`, { name }));
  }

  /** Needs Manage Channels. Deletes the channel and its messages for everyone. */
  deleteChannel(serverId: string, channelId: string) {
    return this.guard(() => this.o.api.delete(`/servers/${serverId}/channels/${channelId}`));
  }

  createInvite(serverId: string) {
    return this.guard(() => this.o.api.post<schemas.Invite>(`/servers/${serverId}/invites`, {}));
  }

  /** What the signed-in user may do in a channel, resolved with the shared permission code. */
  can(serverId: string, channelId: string, flag: bigint): boolean {
    const s = this.state.chat.servers[serverId];
    const userId = this.state.chat.userId;
    const member = userId ? s?.members[userId] : undefined;
    if (!s || !userId || !member) return false;
    const everyone = s.roles[serverId];
    const channel = s.channels[channelId];
    const overrides = channel?.overrides ?? [];
    const toOverride = (o: schemas.ChannelOverride) => ({ allow: BigInt(o.allow), deny: BigInt(o.deny) });
    const roles: Record<string, { allow: bigint; deny: bigint }> = {};
    const members: Record<string, { allow: bigint; deny: bigint }> = {};
    let everyoneOverride: { allow: bigint; deny: bigint } | undefined;
    for (const o of overrides) {
      if (o.kind === "member") members[o.targetId] = toOverride(o);
      else if (o.targetId === serverId) everyoneOverride = toOverride(o);
      else roles[o.targetId] = toOverride(o);
    }
    const permissions = computePermissions({
      userId,
      ownerId: s.server.ownerId,
      everyoneRole: { id: serverId, permissions: BigInt(everyone?.permissions ?? "0") },
      memberRoles: member.roles.flatMap((id) => (s.roles[id] ? [{ id, permissions: BigInt(s.roles[id]!.permissions) }] : [])),
      channel: { ...(everyoneOverride ? { everyone: everyoneOverride } : {}), roles, members },
      timedOut: member.timeoutUntil !== null && member.timeoutUntil > Date.now(),
    });
    return (permissions & flag) === flag;
  }

  // ---------------------------------------------------------------- channel messages

  /** Load recent history for a channel, and make this device ready for its encryption. */
  async openChannel(serverId: string, channelId: string): Promise<void> {
    await this.guard(async () => {
      const page = await this.o.api.get<schemas.Message[]>(`/servers/${serverId}/channels/${channelId}/messages`, { limit: 50 });
      this.set((s) => ({ chat: mergeHistory(s.chat, channelId, page) }));
      const members = Object.keys(this.state.chat.servers[serverId]?.members ?? {});
      if (this.e2ee) {
        try {
          await this.e2ee.openChannel(serverId, channelId, members);
        } catch {
          // Not allowed to set up the group (no MANAGE_CHANNELS) or nobody is in it yet:
          // messages stay unreadable until someone with access sets it up.
        }
      }
      await this.decrypt(page);
    });
  }

  /** `edited` forces a fresh read: an edit reuses the message id but carries new ciphertext. */
  private async decrypt(messages: schemas.Message[], edited = false) {
    if (!this.e2ee) return;
    for (const m of messages) {
      if (!edited && m.id in this.state.plaintext && this.state.plaintext[m.id] !== null) continue;
      const payload = await this.e2ee.decryptChannelMessage(m, edited);
      // Our own send can finish while this was waiting; don't wipe what it stored.
      this.set((s) => (payload === null && s.plaintext[m.id] ? {} : { plaintext: { ...s.plaintext, [m.id]: payload } }));
    }
  }

  async sendMessage(serverId: string, channelId: string, text: string, attachments: Attachment[] = []): Promise<void> {
    const body = text.trim();
    if (!body && attachments.length === 0) return;
    await this.guard(async () => {
      if (!this.e2ee) throw new Error("encryption_not_ready");
      const post = async () => {
        const { ciphertext, epoch, payload } = await this.e2ee!.encryptForChannel(channelId, body, attachments);
        const sent = await this.o.api.post<schemas.Message>(
          `/servers/${serverId}/channels/${channelId}/messages`,
          { ciphertext, epoch },
          { idempotencyKey: newIdempotencyKey() },
        );
        return { sent, payload };
      };
      let result;
      try {
        result = await post();
      } catch (err) {
        // Someone lost access: remove them from the group (new keys), then try once more.
        const convId = this.e2ee.channelConversation(channelId);
        if (!(err instanceof ApiError) || err.code !== "rotation_required" || !convId) throw err;
        await this.e2ee.removeRevoked(convId, (err.body ?? {}) as { userIds?: string[]; deviceIds?: string[] });
        result = await post();
      }
      const { sent, payload } = result;
      this.e2ee.rememberSent(sent.id, payload);
      this.set((s) => ({
        chat: applyEvent(s.chat, "MESSAGE_CREATE", sent),
        plaintext: { ...s.plaintext, [sent.id]: payload },
      }));
    });
  }

  /** Encrypt a file on this device and upload it for a channel. Returns what to attach to the message. */
  uploadAttachment(serverId: string, channelId: string, file: { name: string; type: string; bytes: Uint8Array<ArrayBuffer> }) {
    return this.guard(() => uploadChannelFile(this.o.api, { serverId, channelId }, file, this.o.uploadFetch));
  }

  /** Download and decrypt an attachment. */
  fetchAttachment(attachment: Attachment) {
    return this.guard(() => downloadAttachment(this.o.api, attachment, this.o.uploadFetch));
  }

  /**
   * Replace the text of one of your own messages. The new text is encrypted as a fresh message
   * and swapped in; attachments stay as they were. Devices that were offline when you edited
   * may keep showing the old text.
   */
  async editMessage(serverId: string, channelId: string, messageId: string, text: string): Promise<void> {
    const body = text.trim();
    const current = this.state.plaintext[messageId];
    if (!body && !(current && current.attachments.length > 0)) return;
    await this.guard(async () => {
      if (!this.e2ee) throw new Error("encryption_not_ready");
      const { ciphertext, epoch, payload } = await this.e2ee.encryptForChannel(channelId, body, current?.attachments ?? []);
      const updated = await this.o.api.patch<schemas.Message>(`/servers/${serverId}/channels/${channelId}/messages/${messageId}`, { ciphertext, epoch });
      this.e2ee.rememberEdit(messageId, updated.ciphertext, payload);
      this.set((s) => ({ chat: applyEvent(s.chat, "MESSAGE_UPDATE", updated), plaintext: { ...s.plaintext, [messageId]: payload } }));
    });
  }

  deleteMessage(serverId: string, channelId: string, messageId: string) {
    return this.guard(() => this.o.api.delete(`/servers/${serverId}/channels/${channelId}/messages/${messageId}`));
  }

  sendTyping(serverId: string, channelId: string) {
    return this.o.api.post(`/servers/${serverId}/channels/${channelId}/typing`).catch(() => undefined);
  }

  // ---------------------------------------------------------------- moderation

  /** Server-wide permission, ignoring channel overrides. */
  canServer(serverId: string, flag: bigint): boolean {
    return this.can(serverId, "", flag);
  }

  /** Reports for the channels this moderator can handle. */
  reports(serverId: string, status?: schemas.ReportStatus) {
    return this.o.api.get<schemas.Report[]>(`/servers/${serverId}/reports`, { status, limit: 50 });
  }

  setReportStatus(serverId: string, reportId: string, status: schemas.ReportStatus, reason?: string) {
    return this.o.api.patch<schemas.Report>(`/servers/${serverId}/reports/${reportId}`, { status, ...(reason ? { reason } : {}) });
  }

  /** Report messages from a channel. The text is what this device decrypted; moderators can read it. */
  reportMessages(serverId: string, channelId: string, category: schemas.ReportCategory, messages: { id: string; content: string }[], note?: string) {
    return this.guard(() => this.o.api.post(`/servers/${serverId}/reports`, { channelId, category, messages, ...(note ? { note } : {}) }));
  }

  auditLog(serverId: string, filter: { action?: schemas.AuditAction; before?: string } = {}) {
    return this.o.api.get<schemas.AuditLogEntry[]>(`/servers/${serverId}/audit-log`, { ...filter, limit: 50 });
  }

  bans(serverId: string) {
    return this.o.api.get<schemas.Ban[]>(`/servers/${serverId}/bans`, { limit: 100 });
  }

  kick(serverId: string, userId: string, reason?: string) {
    return this.guard(() => this.o.api.delete(`/servers/${serverId}/members/${userId}`, reason ? { reason } : {}));
  }

  timeout(serverId: string, userId: string, seconds: number, reason?: string) {
    return this.guard(() => this.o.api.put(`/servers/${serverId}/members/${userId}/timeout`, { seconds, ...(reason ? { reason } : {}) }));
  }

  // ---------------------------------------------------------------- this account's devices

  devices() {
    return this.o.auth.devices();
  }

  /** New devices waiting for this one to approve them. */
  deviceRequests() {
    return this.o.auth.deviceRequests();
  }

  answerDeviceRequest(id: string, approve: boolean) {
    return this.o.auth.answerDeviceRequest(id, approve);
  }

  /** Sign a device out and remove it from every encrypted conversation. Not the one you are using. */
  revokeDevice(id: string) {
    return this.o.auth.revokeDevice(id);
  }

  /** Moderator: stop someone's screen share. Needs MUTE_MEMBERS. */
  endStream(serverId: string, userId: string, reason?: string) {
    return this.guard(() => this.o.api.post(`/servers/${serverId}/voice/${userId}/end-stream`, reason ? { reason } : {}));
  }

  /** Moderator: remove someone from a voice call. Needs MUTE_MEMBERS. */
  disconnectFromVoice(serverId: string, userId: string, reason?: string) {
    return this.guard(() => this.o.api.delete(`/servers/${serverId}/voice/${userId}`, reason ? { reason } : {}));
  }

  removeTimeout(serverId: string, userId: string) {
    return this.guard(() => this.o.api.delete(`/servers/${serverId}/members/${userId}/timeout`, {}));
  }

  ban(serverId: string, userId: string, opts: { reason?: string; deleteMessageSeconds?: number } = {}) {
    return this.guard(() =>
      this.o.api.put(`/servers/${serverId}/bans/${userId}`, {
        ...(opts.reason ? { reason: opts.reason } : {}),
        deleteMessageSeconds: opts.deleteMessageSeconds ?? 0,
      }),
    );
  }

  unban(serverId: string, userId: string) {
    return this.guard(() => this.o.api.delete(`/servers/${serverId}/bans/${userId}`, {}));
  }

  createRole(serverId: string, name: string, permissions: bigint) {
    return this.guard(() => this.o.api.post<schemas.Role>(`/servers/${serverId}/roles`, { name, permissions: permissions.toString() }));
  }

  updateRole(serverId: string, roleId: string, change: { name?: string; permissions?: bigint }) {
    const body = { ...(change.name !== undefined ? { name: change.name } : {}), ...(change.permissions !== undefined ? { permissions: change.permissions.toString() } : {}) };
    return this.guard(() => this.o.api.patch<schemas.Role>(`/servers/${serverId}/roles/${roleId}`, body));
  }

  deleteRole(serverId: string, roleId: string) {
    return this.guard(() => this.o.api.delete(`/servers/${serverId}/roles/${roleId}`));
  }

  setMemberRole(serverId: string, userId: string, roleId: string, on: boolean) {
    const path = `/servers/${serverId}/members/${userId}/roles/${roleId}`;
    return this.guard(() => (on ? this.o.api.put(path) : this.o.api.delete(path)));
  }

  // ---------------------------------------------------------------- privacy and data

  // ---------------------------------------------------------------- names

  /** People we already asked about, so people with no profile are not asked about again and again. */
  private profileAsked = new Set<string>();

  /** Fetch names for people not seen yet. Quiet on failure: the app falls back to short ids. */
  async ensureProfiles(userIds: readonly string[]): Promise<void> {
    const wanted = [...new Set(userIds)].filter((id) => id && !this.profileAsked.has(id)).slice(0, schemas.LOOKUP_LIMIT);
    if (wanted.length === 0) return;
    for (const id of wanted) this.profileAsked.add(id);
    try {
      const { profiles } = await this.o.api.post<schemas.LookupProfilesResponse>("/account/profiles/lookup", { userIds: wanted });
      this.set((s) => ({ profiles: { ...s.profiles, ...profiles } }));
    } catch {
      for (const id of wanted) this.profileAsked.delete(id);
    }
  }

  // ---------------------------------------------------------------- blocking

  private async loadBlocks(): Promise<void> {
    try {
      const list = await this.o.api.get<schemas.BlockedUser[]>("/account/blocks");
      this.set({ blocks: list.map((b) => b.userId) });
    } catch {
      // Keep what we had; the next sign-in tries again.
    }
  }

  /** Stops new DMs both ways and hides their messages here. They are not told. */
  async blockUser(userId: string): Promise<void> {
    await this.guard(async () => {
      await this.o.api.put(`/account/blocks/${userId}`);
      this.set((s) => ({ blocks: s.blocks.includes(userId) ? s.blocks : [...s.blocks, userId] }));
    });
  }

  async unblockUser(userId: string): Promise<void> {
    await this.guard(async () => {
      await this.o.api.delete(`/account/blocks/${userId}`);
      this.set((s) => ({ blocks: s.blocks.filter((id) => id !== userId) }));
    });
  }

  /** This account's own names, or null if none chosen yet. */
  async myProfile(): Promise<schemas.Profile | null> {
    return (await this.o.api.get<{ profile: schemas.Profile | null }>("/account/profile")).profile;
  }

  /** Throws ApiError `username_taken` (409) or `username_required` (400). */
  async saveProfile(change: schemas.UpdateProfileRequest): Promise<schemas.Profile> {
    const saved = await this.o.api.put<schemas.Profile>("/account/profile", change);
    const me = this.state.chat.userId;
    if (me) this.set((s) => ({ profiles: { ...s.profiles, [me]: saved } }));
    return saved;
  }

  /** Your nickname in one server. Pass null to go back to your display name. */
  setNickname(serverId: string, nick: string | null) {
    return this.guard(() => this.o.api.patch(`/servers/${serverId}/members/@me`, { nick }));
  }

  getPrivacy() {
    return this.o.api.get<schemas.PrivacySettings>("/account/privacy");
  }

  updatePrivacy(change: schemas.UpdatePrivacyRequest) {
    return this.o.api.put<schemas.PrivacySettings>("/account/privacy", change);
  }

  /**
   * Delete this account. Refused with `legal_hold` (kept for a legal reason we may not
   * be able to explain) or `owns_servers` (delete or hand on your servers first).
   * Resolves to the refusal code, or null once the account is gone and this device is wiped.
   */
  async deleteAccount(): Promise<string | null> {
    try {
      await this.o.api.delete("/account", { confirm: "delete my account" });
    } catch (err) {
      return err instanceof ApiError ? err.code : "something_went_wrong";
    }
    this.o.api.setTokens(null);
    // The account and its device are gone, so this state can never be used again.
    await this.reset(true);
    return null;
  }

  /** What the server holds about this account. */
  accountExport() {
    return this.o.api.get<schemas.AccountExport>("/account/export");
  }

  /** The readable history this device holds. Never leaves the device. */
  chatExport(): ChatExport {
    const s = this.state;
    return buildChatExport({ userId: s.chat.userId, dms: s.dms, channelMessages: s.chat.messages, plaintext: s.plaintext }, Date.now());
  }

  // ---------------------------------------------------------------- message requests

  /** Messages from people you share no server with, waiting for you to accept or decline. */
  messageRequests() {
    return this.o.api.get<schemas.MessageRequest[]>("/conversations/requests");
  }

  /** Accept a request: the conversation joins your direct messages. */
  async acceptRequest(request: schemas.MessageRequest): Promise<void> {
    await this.guard(async () => {
      await this.o.api.post(`/conversations/${request.conversationId}/accept`);
      this.convInfo.set(request.conversationId, { kind: "dm", peerId: request.from });
      await this.syncDm(request.conversationId, request.from);
    });
  }

  /** Decline a request. The sender is not told, and cannot ask again. */
  async declineRequest(request: schemas.MessageRequest): Promise<void> {
    await this.guard(() => this.o.api.post(`/conversations/${request.conversationId}/decline`));
  }

  // ---------------------------------------------------------------- direct messages

  async openDm(peerId: string): Promise<string | undefined> {
    return this.guard(async () => {
      if (!this.e2ee) throw new Error("encryption_not_ready");
      const conv = await this.e2ee.openDm(peerId);
      await this.syncDm(conv.id, peerId);
      return conv.id;
    });
  }

  private async syncDm(conversationId: string, peerId?: string) {
    if (!this.e2ee) return;
    try {
      await this.e2ee.sync(conversationId);
    } catch {
      return;
    }
    this.set((s) => ({
      dms: {
        ...s.dms,
        [conversationId]: {
          conversationId,
          peerId: peerId ?? s.dms[conversationId]?.peerId ?? "",
          messages: [...this.e2ee!.messages(conversationId)],
        },
      },
    }));
  }

  // ---------------------------------------------------------------- voice and calls

  private requireVoice(): VoiceService {
    if (!this.voiceService) throw new Error("voice_unavailable");
    return this.voiceService;
  }

  /** Join a voice channel. Asks for screen share only if this person may stream there. */
  joinVoice(serverId: string, channelId: string) {
    return this.guard(() => this.requireVoice().joinChannel(serverId, channelId, this.can(serverId, channelId, Permission.STREAM)));
  }

  /** Leave the current call. In a DM call this ends it for both people. */
  leaveVoice() {
    return this.guard(() => this.requireVoice().leave());
  }

  setMuted(muted: boolean) {
    return this.guard(() => this.requireVoice().setMuted(muted));
  }

  startShare(tier?: QualityTier) {
    return this.guard(() => this.requireVoice().startShare(tier));
  }

  stopShare() {
    return this.guard(() => this.requireVoice().stopShare());
  }

  /** Ring someone in a DM. */
  callUser(peerId: string) {
    return this.guard(() => this.requireVoice().startDmCall(peerId));
  }

  async answerCall(call: schemas.DmCall) {
    await this.guard(() => this.requireVoice().answer(call));
    this.refreshRinging();
  }

  async declineCall(call: schemas.DmCall) {
    await this.guard(() => this.requireVoice().decline(call));
    this.refreshRinging();
  }

  dismissCallNotice() {
    this.set({ callNotice: null });
  }

  /** Remove a person's devices from a conversation (new keys, so they cannot read what comes next). */
  async removeMember(conversationId: string, userId: string): Promise<void> {
    await this.guard(async () => {
      if (!this.e2ee) throw new Error("encryption_not_ready");
      try {
        await this.e2ee.removeMember(conversationId, userId);
      } catch (err) {
        // The commit was rolled back; catch up with whatever won the epoch.
        await this.e2ee.sync(conversationId).catch(() => undefined);
        throw err;
      }
    });
  }

  /** Rotate this device's keys in a conversation. */
  async rotateKeys(conversationId: string): Promise<void> {
    await this.guard(async () => {
      if (!this.e2ee) throw new Error("encryption_not_ready");
      await this.e2ee.rotateKeys(conversationId);
    });
  }

  async sendDm(conversationId: string, text: string): Promise<void> {
    const body = text.trim();
    if (!body) return;
    await this.guard(async () => {
      await this.e2ee!.send(conversationId, body);
      await this.syncDm(conversationId);
    });
  }
}

export { Permission, newId };
