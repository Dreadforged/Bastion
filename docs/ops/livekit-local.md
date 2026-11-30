# Trying voice on your own computer with a local LiveKit

This is for a first real-browser test of voice, DM calls and screen share. Everything stays on your PC. Nothing here rents a server or touches the internet. For a real server, see [`livekit-hardening.md`](livekit-hardening.md).

**Status:** the code side has only been checked with fakes (a fake LiveKit and a fake room in tests). No one has yet run this guide against a live LiveKit server or a browser. The steps below are written from the code and LiveKit's documented dev mode. If a step does not behave as described, note what you saw; that is the point of the test.

## 1. Run a LiveKit server

LiveKit has a development mode with a fixed key and secret. Use it on your own PC only, never on a public machine.

**With Docker Desktop** (Command Prompt):

```
docker run --rm -p 7880:7880 -p 7881:7881 -p 7882:7882/udp livekit/livekit-server --dev --node-ip 127.0.0.1
```

**Or without Docker:** download the Windows build of `livekit-server` from LiveKit's GitHub releases page, unzip it, and in Command Prompt run:

```
livekit-server --dev --node-ip 127.0.0.1
```

Leave the window open. Dev mode listens on port 7880 and uses the API key `devkey` and the secret `secret`. `--node-ip 127.0.0.1` makes it advertise the loopback address, which is what a browser on the same PC needs. If Windows asks about the firewall, allow private networks only.

## 2. Tell the local API about it

Create the file `workers\api\.dev.vars` (it is ignored by git, so it will not be committed) with these three lines:

```
LIVEKIT_URL=ws://localhost:7880
LIVEKIT_API_KEY=devkey
LIVEKIT_API_SECRET=secret
```

Then start the app as in [`../local-testing.md`](../local-testing.md): `npm run dev:api` in one window, `npm run dev:web` in another. If the API was already running, close it and start it again so it reads the new file.

Until all three values are set, voice answers `503 voice_unavailable` and the app says voice is not available. That is the quickest way to tell the file was not read.

The Worker uses `ws://localhost:7880` two ways: it hands that address to the browser, and it calls LiveKit's admin address `http://localhost:7880` when a moderator removes someone or ends a stream. A test (`workers/api/test/livekit-local.test.ts`) checks that these settings produce valid tokens and the right admin address.

Plain `ws://` is fine here because `localhost` counts as a secure context in browsers, so the frame encryption still works. Do not use these values anywhere but your PC.

## 3. Run the test

You need two people, so use two browser profiles (see "Using more than one account" in `local-testing.md`). Use Chrome or Edge first.

1. Profile 1: sign in as **alice**. Profile 2: sign in as **bob**.
2. Both open the Bastion Dev server and join the **voice-lounge** channel.
3. Speak in one and listen in the other. Mute and unmute.
4. Open a DM between alice and bob and start a call from the DM. The other side should see the ring, accept, and hear audio.
5. As alice, share a screen. Bob should see it. Stop sharing.
6. Moderator removal. The API routes for ending a stream and disconnecting someone from a call exist and are tested with a fake LiveKit, but the web app has no button for them yet (it only shows them in the audit log). To try them you would have to call the routes by hand as bob; skip this step unless you want to, and note it as untested against a real server.
7. Join with a third profile as **carol** and check everyone still hears each other.

## 4. What to look for

These are the things no test can tell us, in order of importance.

- **Audio really is encrypted on the wire.** In Chrome open `chrome://webrtc-internals`, find the connection and check the receiver is decoding. For a stronger check, change one side's key on purpose (join with a modified build, or leave and rejoin at the wrong moment) and confirm the audio turns to silence or noise rather than staying clear.
- **Key changes.** When a third person joins or someone leaves, audio continues without a long gap. Watch for a brief drop at the change; more than a second or two is worth reporting.
- **Video after a key change.** For screen share, the picture should come back after a join or leave without needing to stop and restart the share.
- **Browser differences.** Repeat in Firefox and in Safari if you can. They handle encoded media differently and the encryption may behave differently or not work.
- **Revoked screen share.** Taking away the STREAM permission mid-share should stop the share at LiveKit. If the track keeps playing, the fix is to remove the person and make them rejoin (noted in `livekit-hardening.md`).
- **DM call ring.** An offline callee will not hear the ring. That is known; no push notifications exist.
- **Console and network.** Keep the browser developer console open. Report any red errors, and any failed request to `/voice` or `/call` routes on the API.

## 5. What this does not cover

A local LiveKit in dev mode is not a real deployment. It does not test:

- the hardened server setup, firewall, TURN or the `ops/livekit/setup.sh` script;
- calls across the internet, NAT, or people behind strict networks;
- load, or the per-server bandwidth limit;
- LiveKit's own behaviour under a pinned production version;
- the headers and Content-Security-Policy of the built web app. The dev server does not send them. Before launch, test a built copy with `WEB_LIVEKIT_URL` set (see `apps/web/scripts/headers.mjs`) so the policy allows the LiveKit address and the encryption worker.

## 6. What is still waiting on a live server

Everything checked so far uses fakes. These need a real LiveKit server and real browsers before voice can be switched on:

1. Frames actually leave the browser encrypted, and the other browser decrypts them.
2. A keyframe after a key change decodes.
3. Chrome, Firefox and Safari all work.
4. Removing someone, ending a stream and taking away screen share take effect at LiveKit.
5. DM call ring, accept, decline and hang-up, end to end.
6. The hardened server script on a throwaway VM.
7. A longer provider trial and a load test.

## Clean up

Close the LiveKit window, and delete `workers\api\.dev.vars` if you do not want voice on next time.
