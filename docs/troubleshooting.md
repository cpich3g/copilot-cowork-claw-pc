# Troubleshooting

Logs are in `%LOCALAPPDATA%\claw-pc\logs`: `server.err.log`, `caddy.err.log`,
`tunnel.out.log`, `smoke.log` and `selftest.log`. If you share one when asking for help, remove
anything that starts with `cowork-` first: that's your secret.

## Starting JJ PC

| What you see | What to do |
| --- | --- |
| "Please extract the whole zip first" | Right-click the zip, choose **Extract All**, then run `Start-Claw.cmd` from the extracted folder. |
| "Windows protected your PC" | Select **More info → Run anyway**. It's a plain script, so you can read it first. |
| "Please run Start-Claw.cmd normally, not Run as administrator" | Double-click it normally. JJ PC deliberately refuses administrator rights. |
| "winget isn't available" | Install **App Installer** from the Microsoft Store, then try again. |
| "... still isn't available" after an install | Close the window and double-click `Start-Claw.cmd` again so Windows picks up the new app. |
| "Port 38787, 38788 or 38789 is already in use" | Run `.\Start-Claw.cmd -Stop`. If another app is using the port, close it. |
| "Building the server failed" | Check your internet connection (it downloads packages from npm) and try again. |

## Dev tunnel

| What you see | What to do |
| --- | --- |
| Sign-in fails | Try a different account: run `devtunnel user login -g` to use GitHub, then start again. |
| "Couldn't create the dev tunnel" | Your organisation may block dev tunnels or anonymous tunnel access. Try signing in with a personal Microsoft or GitHub account, or ask your IT team. |
| "The tunnel didn't connect" | Check your internet connection. Some company networks block `*.devtunnels.ms`. See `tunnel.out.log`. |
| "The end-to-end test failed" | See `smoke.log`. Stop JJ PC and run `.\Start-Claw.cmd -SelfTest` to check everything locally. |
| "The dev tunnel stopped" after sleep or a network change | Double-click `Start-Claw.cmd` again. |
| The saved tunnel no longer exists | Restore the approved Cowork tunnel before claiming internet connectivity. `.\Start-Claw.cmd -LocalOnly` keeps the authenticated local server, proxy and Edge bridge available without creating or exposing a tunnel. |

## Cowork

| What you see | What to do |
| --- | --- |
| No **Upload plugin** option | Your admin may not allow custom plugins. Ask them. |
| Cowork says the plugin already exists | Remove the old one (**Customize → Plugins → JJ PC → Remove**), then upload again. |
| Cowork doesn't use JJ PC | Check the JJ PC window is open and running, start a **new** conversation, check **JJ PC** is on under **Sources**, and say "on my PC" or "on JJ PC" in your request. |
| It worked before, but not after `-Rotate` or reinstalling | The secret URL changed. Upload the new `jj-pc-plugin-READY.zip` (run `.\Start-Claw.cmd -Plugin` if you deleted it). |
| A command stops after 25 seconds | That's deliberate: Cowork expects every call to finish within 30 seconds. Ask Cowork to run it as a background job. |
| `edge_status` says the Edge extension is disconnected | Keep JJ PC running, make sure the extension is enabled in the intended Edge profile, and restart Edge or reload the extension at `edge://extensions`. The bridge uses port 38789 on loopback only. |
| `edge_status` reports `extensionOutOfDate` | Reload the current `edge-extension` folder at `edge://extensions`; confirm `edge_status` shows the expected version before retrying. |
| `edge_read` lists an embedded frame as unreadable | Reload the extension at `edge://extensions`, then read the page again after the report finishes loading. Only visible HTTP(S) frames are inspected; hidden frames and unsupported browser targets are excluded. |
| The report is visible but `edge_read` returns no frames | Check that the loaded bridge matches the server. Version 1.4.1 merges cross-process frame trees; earlier readers could see only the MSXI shell. Read `frameDiscovery` and per-frame errors rather than switching to a guessed Power BI URL. |
| OCR returns text but all click coordinates are zero | Update the server build. Windows OCR exposes bounding rectangles on words, not lines; the corrected server unions word rectangles and rejects zero-sized bounds. |
| A report click succeeds but its dropdown does not change | Use bridge 1.5.0 or later for trusted mouse input, then read until the rendered state changes. Use `edge_press_key` with ArrowRight to expand a tree item without toggling selection. |
| Controls disappear when My Report Bookmarks opens | The reader must recognize the active modal even when the app marks its host aria-hidden. Update the bridge; background controls remain excluded while the modal is open. |
| Scrolling times out after switching Edge tabs | Input tools now activate the requested tab without foregrounding Edge, and timed-out operations release the debugger. Keep the intended profile open and re-read before retrying. |
| Cowork reads a report page but misses chart or canvas values | Use `edge_visual_read` on the same tab after `edge_read`. It runs Windows OCR locally and returns text bounds with viewport dimensions. Use `edge_scroll` over the report to expose content below the fold, then re-read; use `edge_click_at` for controls with no DOM selector. Coordinates expire after scrolling or resizing, and OCR can misread. |
| Edge does not offer **Developer mode** or **Load unpacked** | Your organisation may block unpacked extensions. Ask your IT team; do not bypass the policy. |

## Starting again from scratch

```powershell
.\Start-Claw.cmd -Uninstall
.\Start-Claw.cmd
```

This makes a new tunnel, keys and plugin. Remove the old JJ PC plugin in Cowork and upload the
new one.
