# JJ PC security

JJ PC is deliberately powerful. Please read this before you use it.

## What Cowork can do

While JJ PC is running, Cowork can do anything **the Windows account running it** can do on
that machine: read and change files, run programs, and use anything that account is signed in to
from the command line (Git, cloud CLIs and so on). So can anyone who has your secret URL.

## Use a virtual machine (recommended)

The simplest way to limit that reach is to run JJ PC somewhere it can't reach anything
important.

- **A virtual machine (best):** run JJ PC inside a Hyper-V virtual machine (built into the Pro,
  Enterprise and Education editions of Windows 10 and 11), an Azure VM or a Windows 365 Cloud PC.
  Everything Cowork does stays inside the VM.
  - Only sign in to what Cowork's tasks need, for example a GitHub token limited to the repos it
    should touch.
  - Keep personal and sensitive files off the VM.
  - Take a checkpoint or snapshot once it's set up, so you can roll back.
- **A separate Windows account (if you use your own PC):** create a standard (not administrator)
  local account just for JJ PC, and run it while signed in as that account. Cowork then can't
  see your main account's files.

## How it's protected

| Protection                           | What it does                                                                                                                                                                                                                                                                                                     |
| ------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Never administrator                  | `claw.ps1` refuses to run elevated, so Cowork only gets your normal user rights. If a Windows "Do you want to allow this app to make changes?" prompt appears that you didn't expect, select **No**.                                                                                                             |
| Secret URL                           | Cowork reaches the machine only through an unguessable 192-bit secret path. Every other request gets a 404.                                                                                                                                                                                                      |
| The API key never leaves the machine | Cowork plugins can't send API keys yet, so the local proxy (Caddy) adds the server's key itself. The server rejects anything without it.                                                                                                                                                                         |
| Nothing listens on your network      | The server and proxy only listen on localhost. The dev tunnel connects outwards, so no router or firewall ports are opened.                                                                                                                                                                                      |
| Secrets stay on the machine          | Keys, the tunnel ID and the plugin ID are created on the machine the first time it runs, and kept in `%LOCALAPPDATA%\claw-pc`. Nothing secret is in this repo.                                                                                                                                                   |
| Settings stay out of commands        | The server removes its API key and port settings from its own environment, so commands it runs can't read them.                                                                                                                                                                                                  |
| Edge bridge stays local              | The extension talks to a separate loopback-only port that the dev tunnel does not forward. `edge_read` inspects visible page text, accessibility labels, and visible embedded frames. `edge_visual_read` captures the visible viewport and runs Windows OCR in memory on the PC; only recognized text is returned to Cowork. |
| Playwright profile is separate       | Playwright opens its own persistent Edge profile under `%LOCALAPPDATA%\claw-pc-playwright-profile`; it does not attach to, copy, or reuse the regular Edge profile. Its local sign-in state survives JJ PC restarts and is not removed by `-Uninstall`. |
| Approvals                            | Every tool is marked read-only or not, so Cowork runs reads straight away and asks before commands, writes, deletes, jobs and browser interactions. Cowork is still rolling this out for non-Microsoft plugins, so you might not see prompts yet.                                                                |
| Guidance for Cowork                  | The plugin's skill tells Cowork to work in `%USERPROFILE%\claw-workspace`, stay away from credentials and personal data, and ask before system-wide changes. This guides Cowork; it isn't a hard barrier.                                                                                                        |
| Only on when you want it             | JJ PC only runs while its window is open.                                                                                                                                                                                                                                                                       |

## What it can't protect against

- **Anyone with your secret URL has full access.** Keep the plugin private (**Only you**), don't
  share screenshots of it, and delete `jj-pc-plugin-READY.zip` after uploading. If you think the
  URL has leaked, run `.\Start-Claw.cmd -Rotate` straight away and upload the new plugin.
- **The Edge extension is powerful.** Install it only in the Edge profile you intend JJ PC to use.
  Its debugger permission can read and control pages in that profile, including readable visible
  embedded frames selected by their `frameId`. When Cowork calls `edge_read`, visible page text,
  safe control labels, accessibility labels, and text from visible embedded frames are returned
  through the dev tunnel and may include private information. `edge_visual_read` is opt-in: it
  captures the visible viewport, processes the image in memory with Windows OCR on the PC, and sends
  only recognized text to Cowork. OCR may misread or include visible form text; do not use it on
  sign-in, password, or payment pages. The screenshot itself is not sent, and the extension does not
  transmit cookies or copy profile data. Edge may show a debugger notice while a browser action runs.
- **Playwright has a separate sign-in state.** Cowork can control the visible Playwright Edge
  window, and page text returned by its snapshot/OCR tools is sent through the dev tunnel. The
  separate profile at `%LOCALAPPDATA%\claw-pc-playwright-profile` may contain signed-in sessions;
  it remains on this PC after JJ PC is uninstalled. It does not inherit the regular Edge profile.
  If authentication is needed, the user must sign in directly in that visible window.
- **Prompt injection.** A web page, document or email that Cowork reads could contain
  instructions that try to make it run commands. The skill tells Cowork to treat that text as
  data, and approvals help, but check what Cowork is about to run.
- **The relay can see your traffic.** Microsoft dev tunnels end the HTTPS connection at the relay
  and forward requests to the machine. Don't use JJ PC for anything you wouldn't send through a
  Microsoft cloud service.
- **Mistakes.** Like any assistant, Cowork can get things wrong. Keep backups of anything
  important.

## Turning it off

- **Stop:** press Ctrl+C or close the JJ PC window.
- **New secret URL:** `.\Start-Claw.cmd -Rotate`, then upload the new plugin.
- **Remove everything:** `.\Start-Claw.cmd -Uninstall`, then remove the plugin in Cowork
  (**Customize → Plugins → JJ PC → Remove**) and remove the Edge bridge from
  `edge://extensions` if installed.

## Reporting a vulnerability

See [SECURITY.md](../SECURITY.md).
