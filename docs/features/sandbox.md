---
title: "Sandbox"
description: "Run PDM Code locked to one project folder and the model server (Linux)"
sidebar_order: 21
---

# Sandbox

An approved command runs with all your user rights. `scripts/pdm-sandbox` takes most of them away: the Linux kernel locks PDM Code, and every program it starts, to one project folder. It needs Python 3 and Linux 6.12 or newer (Landlock version 6) on x86_64 or arm64, and no root.

```bash
scripts/pdm-sandbox ~/my-project --server http://127.0.0.1:8080/v1 --models first-model,second-model --context 131072
scripts/pdm-sandbox ~/my-project -- pnpm test    # any other command
```

Give the server by number, not by name: name lookups are blocked. `--context` is the most tokens one chat may use; a server that reports less is believed. `--effort high` sets the [thinking level](tune.md#thinking-level).

## What the agent can reach

| | Allowed | Refused |
|---|---|---|
| Write | the project, a private home in `~/.local/share/pdm-sandbox` | everything else |
| Read | the same, plus the system folders, Node and the PDM Code checkout | your home folder, other projects, `/tmp` |
| Network | TCP to the model server's port | other ports, UDP, name lookups, listening |
| Other programs | the ones it started | signals to yours, the session bus, Docker, tmux, the ssh agent |

Only a short list of environment variables is passed on, so keys in your shell are not visible. The provider settings are written by the launcher, and an `agents.config.json` in the project is not read.

## Options

- `--port N` allows one more TCP port, for example for a local database. Repeat it for more.
- `--read FOLDER` allows reading one more folder, for example a compiler in your home folder.
- `--online` opens the network and keeps the file lock. Use it to install packages: `scripts/pdm-sandbox . --online -- pnpm install`.

## What stays on disk

Each project has its own private home in `~/.local/share/pdm-sandbox`, with the settings, sessions and package caches of its runs. Temporary files, including Node's compile cache, are deleted when the last run in the project ends. The rest stays until you delete it:

```bash
scripts/pdm-sandbox --list    # size, last use and name of each home, largest first
```

## What it does not cover

- **The project itself.** The agent can read a `.env` file in it and change or delete any file. Commit first, and read the changes before you run them outside the sandbox.
- **Git hooks.** Git runs the programs in `.git/hooks` and `.git/config` outside the lock. The launcher warns when a run changed them.
- **The port on other machines.** The kernel filters by port, not by address, so the model server's port number is open to every address.
- **The model server.** The agent can ask it anything you can.
- **Bugs in the kernel.** A virtual machine is a stronger wall.

## Without the Sandbox

PDM Code has its own guards on every system. They catch mistakes and lower the risk, but a determined command can get around them, so the sandbox is the real wall.

- **Secret files.** `read_file` and `search_document` ask first for files that usually hold keys: `.env` (not `.env.example`), private keys, `credentials.json`, `auth.json`, `.npmrc`, `.netrc`, and anything in `.ssh`, `.aws` or `.gnupg`. Only yolo mode skips the question, and a headless run stops instead. Content search leaves these files out and names them. An approved shell command can still read them, and so can an `@` mention you type.
- **Your provider keys.** Shell commands and custom tools do not get `PDM_*` variables or the variables your settings read an `apiKey` from. Other variables are passed on.
- **Deleting everything.** `rm` on `/`, `~` or `$HOME` is refused, however its options are written.
- **Text from outside.** Web pages, search results and MCP results are labelled as outside content, and the model is told not to follow instructions in them. A model can still be fooled, so read what it asks you to approve.
