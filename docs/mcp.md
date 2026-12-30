# Working on a song from Claude Code (MCP)

Groovekeeper can let an AI from outside the app work on the open project with the same tools, and the same rules, as its built-in AI. The window follows what it does.

This has been tested with a plain HTTP client. It has not yet been tried with Claude Code itself.

## Switch it on

1. Open a project.
2. Settings, "An AI from outside": press the switch.
3. The page says the address and where the file `mcp.json` is. The file holds the address and a token:

   ```json
   { "url": "http://127.0.0.1:53124/mcp", "token": "…" }
   ```

The server listens on this computer only. The token is made anew every time the switch is pressed, and the switch is off every time the app starts. Do not paste the token into a command line or a chat.

## Point a client at it

An MCP client needs the address, and the header `Authorization: Bearer <token>`.

For Claude Code, see its own documentation on HTTP MCP servers for where the address and the header go. Give it the token through an environment variable or a file of settings that only you can read, read from `mcp.json`, since the token changes each time.

## What the client can do

- `begin_stage` first, with `prepare`, `arrange`, `mix` or `master`. It answers with the rules and what the stage is for. A checkpoint is left, so you can go back in the app.
- Then the stage's tools: reading the project, measuring, and edits. Every edit has a reason and a goal, is measured before and after, and is taken back if it made its goal worse.
- `finish_stage` runs the stage's checks and says what was reached.
- It cannot play, export, undo, restore or unlock anything. Those stay yours.

While the app's own AI is at work, the client is told `BUSY` and nothing is done.
