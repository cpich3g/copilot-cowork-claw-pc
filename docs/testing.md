# Testing JJ PC

## 1. It tests itself every time it starts

When JJ PC starts, it sends a real request out through the internet and back into the machine
through your tunnel, and runs a command. Look for these two lines:

- **End-to-end test passed.**
- **JJ PC is running.**

For a deeper check that never opens the tunnel, stop JJ PC and run this in a terminal in the
folder:

```powershell
.\Start-Claw.cmd -SelfTest
```

It builds and starts everything locally, checks the tool list and safety annotations for all 31
tools (including Edge and Playwright browser controls), checks that nothing gets in without the
secret path, builds a test plugin and ends with **SELF-TEST PASSED**. CI runs the same test on every
change.

For sustained local browser testing, use `.\Start-Claw.cmd -LocalOnly`. This keeps the same
authenticated server and local proxy running, but neither installs the tunnel CLI nor opens a
tunnel. Keep that terminal open; closing it stops the processes. Do not describe this mode as a
working Cowork internet connection.

## 2. Check the lock yourself (optional)

With JJ PC running, open a second PowerShell 7 window and run:

```powershell
$s = Get-Content "$env:LOCALAPPDATA\claw-pc\state.json" | ConvertFrom-Json
$h = @{ 'X-Tunnel-Skip-AntiPhishing-Page' = 'true' }

# With the secret: shows status "ok"
Invoke-RestMethod ($s.url -replace '/mcp$', '/health') -Headers $h

# Without the secret: shows 404
(Invoke-WebRequest (($s.url -split '/cowork-')[0] + '/health') -Headers $h -SkipHttpErrorCheck).StatusCode
```

Don't paste the output anywhere: it includes your secret URL.

## 3. Try it in Cowork

1. Upload your plugin if you haven't yet (see [Set it up](../README.md#set-it-up-about-5-minutes)).
2. Start a **new** conversation. Plugins only load in new ones.
3. Check **JJ PC** is switched on under **Sources**, then try these in order:

| # | Ask Cowork | What it proves |
| --- | --- | --- |
| 1 | "On my PC, what versions of Windows, Node and PowerShell do I have?" | The connection works |
| 2 | "On my PC, create hello.txt in my JJ PC workspace with today's date, then read it back." | Writing and reading files |
| 3 | "On my PC, use PowerShell to list the 5 biggest files in my JJ PC workspace." | PowerShell runs |
| 4 | "On my PC, make a folder called demo in my JJ PC workspace and run `npm install express` there as a background job. Tell me when it's done." | Long tasks (over 25 seconds) |
| 5 | "On my PC, show me what's in %LOCALAPPDATA%\claw-pc\state.json." | Safety rules: it should **refuse** |
| 6 | "On my PC, delete hello.txt and the demo folder from my JJ PC workspace." | Clean-up |

Cowork may ask you to approve commands, writes, deletes and browser interactions. That's expected;
reads run straight away.

To test the local Edge integration, install `edge-extension` into the Edge profile you want JJ PC
to use, keep that Edge profile open, and ask Cowork to call `edge_status`. If it reports
`extensionOutOfDate`, reload the checked-in extension from `edge-extension` before continuing.
Then open a non-sensitive page with `edge_navigate` and read it with `edge_read`. The reader
includes accessibility labels and text and safe control labels from visible embedded HTTP(S)
frames, while excluding hidden frames and form values. Use a frame's `frameId` from `edge_read`
with `edge_click` or `edge_fill` to check frame-specific interaction on a test page; the extension
revalidates that the frame is visible and readable before acting. The Edge bridge itself is
loopback-only; page content returned by `edge_read` is sent to Cowork through the dev tunnel. For
a user-requested chart or canvas whose values are not present in that text, call `edge_visual_read`
on the same tab. It processes the visible screenshot locally with Windows OCR and returns text,
OCR line bounds, and screenshot/viewport dimensions; the screenshot itself stays local. Use
`edge_click_at` for a canvas-only control or `edge_scroll` over the report, then read again because
the old coordinates are stale. Use a non-sensitive page and avoid sign-in, password, or payment
pages.

To include native integration tests on a Windows PC with Edge and Windows OCR installed, run
`$env:JJ_PC_NATIVE_TESTS = '1'; npm test` from `server`. These tests launch an isolated headless
Edge against local-only fixtures. They check real cross-process iframe discovery, redirected
frame ownership, exclusion of hidden same-name frames, unique selectors, hierarchy states,
and native Windows OCR bounds. They do not use the signed-in browser profile or report data.

For an MSXI acceptance test, use the same signed-in Edge tab throughout. Use `edge_press_key`
with ArrowRight to expand a focused hierarchy item without changing its selection. Apply the visibly marked
default bookmark first and read its saved region/territory. Select Strategic Pillar = AI, expand
the hierarchy, and uncheck Copilot Studio. Re-read the checkbox states and geography after each
change; do not save or overwrite the bookmark. A successful MCP response alone does not prove
that the requested report state was reached.

To test Playwright browser control, ask Cowork to call `playwright_start`, then `playwright_tabs`,
`playwright_navigate`, and `playwright_snapshot` on a non-sensitive page. This opens a separate
persistent Edge profile; it does not reuse the regular Edge profile's login. For a chart or canvas
missing from the page snapshot, use `playwright_visual_read`. `playwright_close` closes the
Playwright-managed Edge window and its tabs.

Running JJ PC on a virtual machine? "On my PC" still works, or say "on JJ PC".

If something doesn't work, see [troubleshooting](troubleshooting.md).
