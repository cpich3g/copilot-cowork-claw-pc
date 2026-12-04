<div align="center">

# JJ PC for Copilot Cowork

### Let Microsoft 365 Copilot Cowork work on a real Windows machine: a virtual machine or your own PC.

Connect Cowork to your Windows PC or VM to run commands and PowerShell, build and test code,
manage files, and run long jobs from a conversation. Start the server locally and upload your
personal plugin to Cowork.

[![CI](https://github.com/cpich3g/copilot-cowork-claw-pc/actions/workflows/ci.yml/badge.svg)](https://github.com/cpich3g/copilot-cowork-claw-pc/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
![Windows 10 | 11](https://img.shields.io/badge/Windows-10%20%7C%2011-0078D6?logo=windows&logoColor=white)

**[⬇️ Download](https://github.com/cpich3g/copilot-cowork-claw-pc/archive/refs/heads/main.zip)** ·
[Test it](docs/testing.md) · [Troubleshooting](docs/troubleshooting.md) · [Security](docs/security.md)

</div>

> [!WARNING]
> While JJ PC is running, Cowork can do anything the Windows account running it can do: read
> and change files, run programs, and use whatever that account is signed in to. So can anyone
> who gets your secret URL. If you install the Edge bridge, Cowork can also read visible page
> content, accessibility labels, visible embedded-frame text, and opt-in OCR of visible text, and
> interact with tabs in that Edge profile. OCR runs locally, but recognized text may include
> private information. That's why a virtual machine is recommended
> (see [Where to run it](#where-to-run-it)). Keep the plugin private, stop JJ PC when you're not
> using it, and read the [security notes](docs/security.md) first.

## Why it's useful

Cowork already knows your work: your email, meetings, chats and files. What it can't do on its
own is use a real computer. JJ PC gives it one, so Cowork can go from "here's what we need" to
actually doing it.

- **Your context, real results.** Cowork can read a bug report in your inbox, reproduce it, fix
  it and run the tests. Then it can draft the reply with what it found.
- **Your tools.** Git, Node.js, Python, .NET, the Azure CLI, the Power Platform CLI: if it runs on
  Windows, Cowork can use it, and it can install what's missing.
- **Long jobs are fine.** Builds, installs and test runs happen in the background while Cowork
  checks on them, so they don't hit Cowork's time limit.
- **One plugin, not a connector per task.** 31 tools cover commands, PowerShell, files, background
  jobs, machine info, the Edge profile where you install the bridge, and a separate Playwright Edge
  profile.
- **Nothing to host.** You don't need a public IP address, a domain or any firewall changes. A
  Microsoft dev tunnel connects the machine to Cowork.

Things to try:

> Read the bug report in my inbox from this morning, reproduce it on my PC and tell me what's
> causing it.
>
> On my PC, clone our repo, run the tests as a background job and summarise any failures.
>
> Use the Power Platform CLI on my PC to build and deploy my code app to my dev environment.
>
> Update the project on my PC to match what we agreed in yesterday's design meeting, then show me
> the changes.

## Where to run it

JJ PC runs on any Windows 10 or 11 machine, virtual or physical, with the same steps.

**Use a virtual machine if you can.** While JJ PC is running, Cowork can do anything the
Windows account running it can do, and so can anyone who gets your secret URL. On a virtual
machine, that reach stops at the VM. On your own PC, it includes your files, your apps and
everything you're signed in to.

| | Virtual machine (recommended) | Your own PC |
| --- | --- | --- |
| What Cowork can reach | Only what's on the VM | Everything your Windows account can reach: files, apps and signed-in tools |
| If something goes wrong | Roll back or delete the VM | Your own files and settings are affected |
| Extra setup | Creating the VM | None |

Good options for the VM:

- **Hyper-V**, built into the Pro, Enterprise and Education editions of Windows 10 and 11, on the
  PC you already have.
- **An Azure VM or a Windows 365 Cloud PC**, if you have one and your organisation allows dev
  tunnels. It doesn't need a public IP address or open ports.

Tips:

- **Only sign in to what Cowork's tasks need.** For example, use a GitHub token limited to the
  repos it should touch, not your main account.
- **Keep personal and sensitive files off the VM.**
- **Take a checkpoint or snapshot** once it's set up, so you can roll back.
- **On a cloud VM, disconnect from Remote Desktop instead of signing out**, so JJ PC keeps
  running.

Using your own PC? Stop JJ PC when you're not using it. The
[security notes](docs/security.md#use-a-virtual-machine-recommended) explain how to run it under
a separate Windows account.

## What you need

- A **Windows 10 or 11** machine, ideally a virtual machine (see [Where to run it](#where-to-run-it)).
- **Microsoft 365 Copilot with Cowork**, and permission to upload your own plugins (in Cowork:
  **Customize → Plugins → Upload plugin**).
- A **Microsoft** (work, school or personal) **or GitHub** account, to sign in to Microsoft dev
  tunnels.

Everything else (PowerShell 7, Node.js, Caddy and the dev tunnel tool) is installed for you.
To browse with a signed-in Edge profile, load the included extension into that profile once.

## Set it up (about 5 minutes)

1. **Download and extract.** [Download the zip](https://github.com/cpich3g/copilot-cowork-claw-pc/archive/refs/heads/main.zip),
   right-click it and choose **Extract All**.
2. **Start it.** Open the extracted folder and double-click **`Start-Claw.cmd`**.
   The first run installs what's missing (approve any Windows prompts), asks you to sign in to
   dev tunnels in your browser, builds everything and tests it over the internet. When you see
   **JJ PC is running**, leave the window open.
3. **Connect your Edge profile (optional).** In the Edge profile you want JJ PC to use, open
   `edge://extensions`, turn on **Developer mode**, choose **Load unpacked**, and select this
   repo's `edge-extension` folder. Review the extension's permission to control tabs and read page
   content. Keep Edge open and the extension enabled while using browser tools.
4. **Upload your plugin.** File Explorer opens with **`jj-pc-plugin-READY.zip`** selected (in
   your Downloads folder). In Cowork, go to **Customize → Plugins → Upload plugin**, choose that
   file, pick **Only you**, then **Apply**. Afterwards, delete the file: it contains your secret URL.
5. **Try it.** Start a **new** Cowork conversation, check **JJ PC** is switched on under
   **Sources**, and ask:

   > On my PC, what versions of Windows, Node and PowerShell do I have?

   For browser access, ask Cowork to check `edge_status`, then open or read a page in your chosen
   Edge profile. For Playwright-driven browsing, ask it to call `playwright_start`; this opens a
   separate persistent Edge profile and does not reuse your regular Edge sign-in.

More to try in [docs/testing.md](docs/testing.md).

## Everyday use

- **Start:** double-click `Start-Claw.cmd` (a few seconds after the first time) and keep the
  window open.
- **Stop:** press **Ctrl+C** or close the window. Cowork can't reach the machine while it's stopped.
- The machine needs to be on, online and signed in.

For these options, open a terminal in the folder (in File Explorer, right-click inside the
folder → **Open in Terminal**):

| Command | What it does |
| --- | --- |
| `.\Start-Claw.cmd -Rotate` | Makes a new secret URL (the old one stops working). Upload the new plugin it makes. |
| `.\Start-Claw.cmd -Plugin` | Rebuilds the plugin during startup, for example if you deleted the previous file. |
| `.\Start-Claw.cmd -PackageOnly` | Rebuilds only the plugin from the saved URL; keeps a running JJ PC online. |
| `.\Start-Claw.cmd -Stop` | Stops JJ PC if it was left running. |
| `.\Start-Claw.cmd -SelfTest` | Tests everything on the machine without opening the tunnel. |
| `.\Start-Claw.cmd -LocalOnly` | Keeps the authenticated local server and Edge bridge running without a tunnel; not reachable from Cowork over the internet. |
| `.\Start-Claw.cmd -Uninstall` | Deletes local JJ PC state; remove the Cowork plugin and Edge bridge separately. |

**Compatibility note:** The existing launcher and script filenames (`Start-Claw.cmd` and
`claw.ps1`), local state folder (`%LOCALAPPDATA%\claw-pc`), and workspace folder
(`%USERPROFILE%\claw-workspace`) are retained so existing installations keep working.

**Updating:** download the latest zip and extract it over your folder (or `git pull`), then start
as normal. JJ PC rebuilds itself and tells you if the plugin needs uploading again.

## How it works

```mermaid
flowchart LR
    A["Copilot Cowork<br/>JJ PC plugin"] -->|"HTTPS + secret URL"| B["Microsoft dev tunnel<br/>*.devtunnels.ms"]
    subgraph PC["Your Windows VM or PC - runs as you, never as administrator"]
        B --> C["Caddy on localhost:38788<br/>checks the secret path, adds the API key"]
        C --> D["JJ PC server on localhost:38787<br/>31 MCP tools"]
        D --> E["PowerShell, CLIs, files and jobs<br/>starting in claw-workspace"]
        D --> F["Loopback-only Edge bridge<br/>localhost:38789; not tunneled"]
        G["Edge extension in the chosen profile"] --> F
    end
```

- **Cowork plugins can't send API keys yet**, so the key stays on the machine. A small local proxy
  (Caddy) only answers on an unguessable secret path, and adds the key itself.
- A **Microsoft dev tunnel** gives Cowork a stable HTTPS address for the machine without opening
  any ports on your router or firewall.
- The **JJ PC server** gives Cowork 31 tools: `exec`, `powershell`, `fs_read`, `fs_write`,
  `fs_list`, `fs_search`, `fs_op`, `fs_stat`, `job_start`, `job_status`, `job_output`,
  `job_cancel`, `job_list`, `system_info`, `edge_status`, `edge_navigate`, `edge_read`,
  `edge_visual_read`, `edge_click`, `edge_click_at`, `edge_scroll`, `edge_press_key`, `edge_fill`,
  `playwright_start`, `playwright_tabs`, `playwright_navigate`, `playwright_snapshot`,
  `playwright_visual_read`, `playwright_click`, `playwright_fill` and `playwright_close`. Reads run
  straight away; Cowork asks before commands,
  writes, deletes, jobs and browser interactions.
- The **Edge bridge** runs only on localhost and is not forwarded through the tunnel. Install the
  extension into the Edge profile you want JJ PC to use. It does not copy profile files or
  cookies. `edge_read` returns visible text, accessibility labels, and readable visible embedded
  frames with frame IDs and safe control labels; pass a frame ID from that result to `edge_click`
  or `edge_fill` to act inside the frame. `edge_visual_read` runs Windows OCR locally and returns
  recognized text with OCR line bounds and screenshot/viewport dimensions, not the screenshot.
  Use `edge_click_at` and `edge_scroll` for controls rendered only on a report canvas, then read
  again because scrolling makes the old coordinates stale. Either result may include private
  page content.
  `edge_press_key` supports keyboard-accessible report hierarchies, including ArrowRight to
  expand without selecting. Actions activate the requested tab without foregrounding Edge.
- **Playwright** opens a separate visible Edge profile stored at
  `%LOCALAPPDATA%\claw-pc-playwright-profile`. It does not reuse or copy the regular Edge profile;
  sign in manually in the Playwright window if a site requires it. The profile persists locally
  across JJ PC restarts.
- The **JJ PC plugin** teaches Cowork how to behave: work in `%USERPROFILE%\claw-workspace`,
  use background jobs for anything slow, stay away from credentials, and ask before system-wide
  changes.

| What | Where |
| --- | --- |
| Keys, tunnel ID, server build and logs | `%LOCALAPPDATA%\claw-pc` |
| Cowork's working folder | `%USERPROFILE%\claw-workspace` |
| Your plugin to upload | `jj-pc-plugin-READY.zip` in your Downloads folder |
| Edge bridge source | `edge-extension` in the extracted repo; install it in the intended Edge profile |
| Playwright Edge profile | `%LOCALAPPDATA%\claw-pc-playwright-profile` |

## Make your own copy

Download or clone this repository to set it up on your own machine. Every secret (keys, secret
URL, tunnel and plugin ID) is created on each machine the first time it runs. Keep the generated
plugin private: it contains your secret URL.

| Path | What it is |
| --- | --- |
| [`Start-Claw.cmd`](Start-Claw.cmd) | Double-click launcher (installs PowerShell 7 if needed) |
| [`claw.ps1`](claw.ps1) | Sets up, starts and tests JJ PC, and builds your plugin |
| [`plugin/`](plugin) | The Cowork plugin: the connector and the `jj-pc` skill |
| [`server/`](server) | The JJ PC MCP server (Node.js and TypeScript) |
| [`docs/`](docs) | Testing, troubleshooting and security |

Every change is tested on Windows by [CI](.github/workflows/ci.yml), which runs
`claw.ps1 -SelfTest`.

## License

[MIT](LICENSE) © 2026 Justin Joy. The original MIT copyright notice is retained in [LICENSE](LICENSE).
