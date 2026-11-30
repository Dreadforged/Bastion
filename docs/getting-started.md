# Getting started: run Bastion on your own computer

This guide takes you from nothing to Bastion running in your web browser, on
your own computer. You do not need to be a programmer, but you will type some
commands. Everything here stays on your computer. Nothing is sent to the
internet and nobody else can reach it.

Allow about 30 minutes the first time. Most of that is waiting for downloads.

Bastion is pre-alpha software. This is the way to look around and try it out,
not a way to chat with other people. To run it for other people, see
[self-hosting.md](self-hosting.md).

## 1. Install the tools

Bastion needs three free tools. Install them in this order, accepting the
default choices.

| Tool | What it is for | Where to get it |
| --- | --- | --- |
| Node.js, version 20 or newer | Runs the server and web page | https://nodejs.org (pick the "LTS" download) |
| Rust | Builds the encryption code | https://rustup.rs (follow the instructions on the page) |
| wasm-pack | Turns the encryption code into something a browser can run | See the command below |

After installing Rust, close and reopen your terminal (see step 2), then install
wasm-pack with this command:

```
cargo install wasm-pack
```

This takes a few minutes. You also need a recent copy of **Chrome** or
**Edge**. They both work with passkeys on your own computer.

To get the code you either download it as a zip file from the repository page
(green "Code" button, then "Download ZIP", then unzip it), or, if you have
Git, clone it.

## 2. Open a terminal in the Bastion folder

A terminal is a window where you type commands.

- **Windows:** open the Bastion folder in File Explorer, click the address bar
  at the top, type `cmd` and press Enter.
- **Mac:** right-click the folder and choose "New Terminal at Folder".
- **Linux:** open a terminal and use `cd` to go to the folder.

Check that the tools are installed. Each of these should print a version
number rather than an error:

```
node --version
cargo --version
wasm-pack --version
```

## 3. One-time setup

Run these in order, waiting for each to finish.

```
npm install
npm run build:wasm -w @bastion/web
cd workers/api
npx wrangler d1 migrations apply DB --local
cd ../..
```

What they do:

1. `npm install` downloads the pieces Bastion is built from.
2. `npm run build:wasm -w @bastion/web` builds the encryption code. This is the
   slow step, up to several minutes. Without it, chat will not load.
3. The last commands create an empty database on your computer. If it asks
   "Ok to proceed?", type `y` and press Enter.

You only do this once. Skip to step 4 next time.

## 4. Start Bastion

You need two terminal windows, both opened in the Bastion folder and both left
open while you use it.

**Window 1, the server:**

```
npm run dev:api
```

Wait until it says `Ready on http://127.0.0.1:8787`.

**Window 2, the web page:**

```
npm run dev:web
```

Now open **http://localhost:5173** in Chrome or Edge. Type `localhost`, not
`127.0.0.1`, or passkeys will refuse to work.

## 5. Try it

The local server has a built-in sign-in picker with ready-made test accounts,
so you can skip passkeys. Look under the sign-in button for **Local test
accounts** and click **Sign in as ...**. [local-testing.md](local-testing.md)
lists the accounts and what each one is for.

To stop Bastion, click each terminal window and press `Ctrl` and `C` together.

## If something goes wrong

| What you see | What to do |
| --- | --- |
| `node` or `cargo` "is not recognized" or "command not found" | Close the terminal, open a new one in the Bastion folder and try again. If it still fails, reinstall that tool. |
| The page loads but chat never opens | The encryption code was not built. Run `npm run build:wasm -w @bastion/web` again and watch for errors. |
| "port 8787 is already in use" or the same for 5173 | Something else is using it. Close it or restart your computer, then start again. |
| Sign-in fails or the passkey box does nothing | Make sure the address bar says `localhost`, not `127.0.0.1`. |
| There is no **Local test accounts** box | The server window is not running, or shows an error. Look at Window 1. |
| You want to start over with a clean database | Stop both windows, delete the folder `workers/api/.wrangler`, then run the last part of step 3 again. |

If you are stuck, open an issue on the repository. Copy the error text from
the terminal into it.
