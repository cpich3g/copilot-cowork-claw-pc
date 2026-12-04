# JJ PC server

The MCP server that JJ PC runs on your Windows machine: 31 tools (`exec`,
`powershell`, `fs_read`, `fs_write`, `fs_list`, `fs_search`, `fs_op`, `fs_stat`, `job_start`,
`job_status`, `job_output`, `job_cancel`, `job_list`, `system_info`) over MCP Streamable HTTP,
plus local Edge browser tools (`edge_status`, `edge_navigate`, `edge_read`, `edge_visual_read`,
`edge_click`, `edge_click_at`, `edge_scroll`, `edge_press_key`, `edge_fill`) and Playwright Edge tools (`playwright_start`, `playwright_tabs`,
`playwright_navigate`, `playwright_snapshot`, `playwright_visual_read`, `playwright_click`,
`playwright_fill`, `playwright_close`). MCP HTTP is protected by an API key in the `x-api-key`
header.

You don't need to do anything in this folder. `claw.ps1` copies it to
`%LOCALAPPDATA%\claw-pc\server`, builds it there and runs it.

## How it's built

- **A few general tools, not dozens of narrow ones.** Commands, PowerShell, files, background jobs
  and machine info cover almost any task, and Cowork can install anything else it needs.
- **Safety annotations on every tool**, so Cowork runs reads straight away and asks before
  commands, writes, deletes, jobs and browser interactions.
- **The server keeps its own settings to itself.** After start-up it removes `API_KEY`,
  `API_KEY_HEADER`, `HOST` and `PORT` from its environment, so commands can't read the key and
  apps they start don't pick up the server's port.
- **Edge uses the chosen local profile.** The extension connects to a separate loopback-only port
  (38789 in the launcher) that is not forwarded by the dev tunnel. It reads visible page content,
  accessibility labels, and visible embedded frames through Edge APIs. For user-requested visual
  content, `edge_visual_read` runs Windows OCR in memory on the PC and returns recognized text,
  OCR line bounds, and screenshot/viewport dimensions for visual navigation with `edge_click_at`
  and `edge_scroll`; it never returns the screenshot. OCR may include visible private or form text.
  The extension never reads hidden frames, raw profile files, or cookies.
- **Playwright uses its own Edge profile.** `playwright_start` opens a visible Edge window with a
  persistent profile at `%LOCALAPPDATA%\claw-pc-playwright-profile`. It does not attach to, copy, or
  reuse the regular Edge profile. Sign in manually in that window if a site requires it; the
  separate profile's session data stays local and survives JJ PC restarts.
- **Background jobs for anything slow.** `claw.ps1` stops `exec` and `powershell` calls after 25
  seconds, because Cowork expects every call to finish within 30. Jobs keep running, save their
  output to log files, and finish only once all their output is written.
- **Stateless HTTP.** Each MCP request gets a fresh server instance; background jobs live in a
  shared job manager, so they outlast any single request.
- **`scripts/selftest.mjs`** checks the tools end to end. `claw.ps1 -SelfTest` and CI run it.

## Working on it

```powershell
cd server
npm ci
npm run build
$env:API_KEY = 'dev'; npm start          # MCP endpoint: http://127.0.0.1:8787/mcp
```

Then, in another window, check it end to end:

```powershell
$env:API_KEY = 'dev'; node scripts/smoke.mjs
```

Keep tool input schemas flat (no `$ref`) and give every new tool safety annotations. The Edge
extension lives in `..\edge-extension`; load it unpacked in the Edge profile JJ PC should use.
