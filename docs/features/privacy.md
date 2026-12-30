---
title: "Privacy"
description: "What PDM Code stores, where, for how long, and what leaves your computer"
sidebar_order: 22
---

# Privacy

PDM Code keeps its data on the computer it runs on. The model server gets the text of each request and nothing else: no session files, no settings, no history.

## What is stored

| What | Where (Linux) | How long |
|------|---------------|----------|
| Sessions: your messages, the replies, tool results | `~/.local/share/pdm/sessions/` | 30 days, `sessions.retentionDays` |
| Plans, task lists and walkthroughs of a session | `~/.local/share/pdm/artifacts/` | as long as the session |
| Prompts you typed, for the up arrow | `~/.config/pdm/.pdm-history` | the last ones, older ones drop out |
| Settings, model servers, API keys | `~/.config/pdm/` | until you delete them |
| Logs: times, sizes, errors | `~/.local/state/pdm/logs/` | until you delete them |
| Token counts for `/usage` | `~/.local/share/pdm/` | until you delete them |
| The public model list | `~/.cache/pdm/models.json` | renewed weekly |
| Checkpoints and undo steps, which hold copies of your files | `.pdm/` in the project | until you delete them |

macOS and Windows use their usual folders for the same things, see [Session Management](session-management.md#storage-location) and [Logging](../configuration/logging.md). Files that can hold your text are readable by your user only. They are not encrypted, so anyone who can log in as you, or read the disk, can read them.

A log normally holds no prompt text. An error from a server is logged as it came, and some servers repeat part of the request in it.

## What leaves your computer

| Request | When | How to stop it |
|---------|------|----------------|
| Your messages, the files the model reads, tool results | every request, to the model server you chose | use a server of your own |
| The model list of models.dev, a plain download | weekly, and only when a hosted provider is set up | `PDM_OFFLINE=1` |
| Web searches and pages | when the model uses `web_search` or `fetch_url` | refuse the request, or turn the tools off |
| MCP servers | when you set them up | remove them |
| Anything a shell command does | when you approve one, or in yolo mode | the [sandbox](sandbox.md) blocks the network except for the model server |

There is no telemetry and no update check.

## Store less

```json
{
  "pdm": {
    "sessions": { "autoSave": false }
  }
}
```

`PDM_LOG_DISABLE_FILE=true` turns the log file off. `pdm --plain` leaves no session behind. To delete everything, remove the folders in the first table.

## The model server

PDM Code cannot see what a server keeps. With llama.cpp, prompts stay in memory unless it was started with `--cache-disk`, `--slot-save-path` or verbose logging (`-v`). Hosted services have their own rules.
