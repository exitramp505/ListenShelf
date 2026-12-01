# ListenShelf — Private Audio from the Mac mini

**Review-branch implementation only.** Nothing in this file has been executed on the owner's Mac mini; this branch is not deployed to GitHub Pages. The original Tailscale Serve configuration must be preserved.

## What this adds

The existing ListenShelf web app can already play HTTPS MP3 recordings. This change adds a **Private Audio** collection source backed by the owner's Mac mini and an external drive. Audio files remain on the drive, not on GitHub or any public storage bucket.

Components:
- scripts/private-audio-server.mjs — read-only HTTP server on **127.0.0.1:48575** (Node.js 24+).
- scripts/private-audio-server.test.mjs — automated tests for identity checks, safe file scanning, and HTTP Range support.
- scripts/install-private-audio-launchagent.mjs — OPTIONAL one-time macOS LaunchAgent setup, after manual testing.
- src/App.tsx — app connection settings in the **Add a collection** dialog; private collections use the existing audio player.
- A **separate** Tailscale Serve HTTPS endpoint, suggested port 8443. Do NOT use Funnel.

Authentication: Tailscale Serve inserts a verified **Tailscale-User-Login** identity header when forwarding requests from authenticated user devices. The backend compares it to the configured allowed login, then provides a private catalog or byte-range audio. Tailscale Serve removes spoofed incoming identity headers. The gateway is bound to localhost to prevent direct network access to its identity-header interface. All file endpoints reject other Tailscale logins.

The ListenShelf website remains public, but **its private audio server cannot be accessed by people who cannot connect through the permitted Tailscale identity**. Separately review all existing tailnet grants, device shares, and account access. A compromised allowed device or another process on the Mac could access recordings; Tailscale is not DRM.

## Prerequisites

1. macOS Mac mini with Node.js 24 or later.
2. Tailscale running on the Mac and the iPhone, signed in to permitted tailnet identities.
3. The external drive is mounted at:
   
    /Volumes/Storage Vault (External Drive)

4. The dedicated empty/read-only-for-server folder exists:

    /Volumes/Storage Vault (External Drive)/ListenShelf Audio

5. The ListenShelf feature branch is available in a **safe, separate clone/worktree**. The previous checkout under ~/Downloads/ListenShelf-main reportedly hung. Do not overwrite it or delete files there until its condition is understood.

## Safe checkout for OpenClaw (avoid the hung Downloads folder)

The repository has historically included large generated directories. Work in a NEW directory and use Git sparse checkout so the tool does not copy tracked node_modules or dist:

    mkdir -p ~/.openclaw/workspace/projects
    git clone --depth 1 --filter=blob:none --sparse \
      --branch feature/private-tailnet-audio \
      https://github.com/exitramp505/ListenShelf.git \
      ~/.openclaw/workspace/projects/ListenShelf-private-audio
    cd ~/.openclaw/workspace/projects/ListenShelf-private-audio
    git sparse-checkout set .github public scripts src
    git status

Do not run these commands if the destination folder already exists; inspect it first. Do not replace ~/Downloads/ListenShelf-main. This clone remains on the review branch, and only the approved source directories are checked out.

## Step 1. Run the backend manually

In Terminal within a working copy of the feature/private-tailnet-audio branch:

    export LISTENSHELF_AUDIO_DIR='/Volumes/Storage Vault (External Drive)/ListenShelf Audio'
    export LISTENSHELF_ALLOWED_TAILSCALE_LOGIN='YOUR-TAILSCALE-LOGIN@example.com'
    node scripts/private-audio-server.mjs

Use the login of the account accessing the service from the iPhone. Do not put this value in the public repository.

In another Terminal session:

    curl http://127.0.0.1:48575/health

Expected response:

    {"status":"ok"}

The private catalog and audio routes deliberately return HTTP 403 unless Tailscale Serve injects the matching identity header. This is expected for a normal unauthenticated localhost curl.

## Step 2. Add a SEPARATE Tailscale Serve endpoint

First inspect the EXISTING configuration:

    tailscale serve status

This route was already present and MUST remain untouched:

    https://mac-mini.tail7a4cb.ts.net/
      -> http://127.0.0.1:65325

Do NOT use tailscale serve reset, tailscale funnel, or commands that replace the port 443/root mapping.

Confirm port 8443 is unused, then add the gateway as an additional, tailnet-only HTTPS listener:

    tailscale serve --bg --https=8443 http://127.0.0.1:48575
    tailscale serve status

Expected ADDITIONAL endpoint:

    https://mac-mini.tail7a4cb.ts.net:8443/

If the existing 443/root route appears to change, stop and restore it with care instead of proceeding.

The macOS App Store/standalone Tailscale client can proxy a local HTTP port. It cannot directly serve local directories; this design does not rely on direct directory serving.

To turn OFF only this extra listener in the future:

    tailscale serve --https=8443 off

Do not reset the complete Serve configuration.

## Step 3. Verify the iPhone's access

1. Confirm the iPhone is actively connected to Tailscale.
2. Open Safari and visit:

    https://mac-mini.tail7a4cb.ts.net:8443/api/library

3. You should see JSON with a collections array. An empty array is correct until files are added.
4. If you see 403, investigate the actual iPhone Tailscale login identity and your allowed login setting, including whether the device is tagged (tagged devices do not receive the same user identity headers). If the page cannot load, inspect Tailscale status, HTTPS certificate, background server logs, and the external drive.

**Do not claim this remote test passed until it has been performed on the owner's devices.**

## Step 4. Connect the web app

The app changes are present only on this feature branch; the LIVE GitHub Pages app will not show this setting until approved and deployed. For browser tests without deployment, run:

    npm ci
    npm run dev

Open the local Vite development site from the Mac (usually http://localhost:5173/ListenShelf/). In the app:
- Click Add a collection.
- Find **Private audio from your Mac mini** below the personal collection import/export controls.
- Enter your private endpoint origin:

    https://mac-mini.tail7a4cb.ts.net:8443

- Click **Connect private audio**.
- Browse Library and look for the **Private Audio** category.
- Click **Refresh files** after adding recordings to the external drive.

For use on iPhone after owner-approved deployment, follow the same instructions within the published ListenShelf site.

**Preview-origin caveat:** The server currently allows HTTPS requests from the published ListenShelf origin and HTTP requests from localhost development. A distinct staging website would need to be explicitly allowlisted before testing iPhone playback from that staging origin.

## Step 5. Test functionality

Run the project checks:

    npm ci
    npm run build
    npm run lint
    npm run test:private-audio

Then test with representative MP3/M4A files in the dedicated folder:
- Catalog listing and title ordering.
- Beginning playback and seeking inside a track.
- Moving between chapters, audio controls, playback speed, pause and resume.
- iPhone Safari and add-to-home-screen app behavior, including background/lock-screen playback.
- Disconnecting Tailscale: catalog and playback must become unavailable.
- Denied access from an unauthorized Tailscale user.
- No unexpected changes to the original port 443/root Tailscale Serve service.

## Optional: start the gateway automatically at macOS login

ONLY after the manual tests pass and the drive is mounted, run:

    node scripts/install-private-audio-launchagent.mjs --login 'YOUR-TAILSCALE-LOGIN@example.com'

The installer:
- Checks that it is running on a Mac.
- Refuses to use any folder not named "ListenShelf Audio."
- Creates an owner-only plist at ~/Library/LaunchAgents/org.listenshelf.private-audio.plist.
- Starts a KeepAlive service on 127.0.0.1:48575 using the currently installed Node binary.
- Logs to ~/Library/Logs/ListenShelf.
- Does NOT modify or reset any Tailscale Serve settings, and refuses to overwrite an existing LaunchAgent.

Diagnostics:

    launchctl print gui/$(id -u)/org.listenshelf.private-audio
    tail -n 30 ~/Library/Logs/ListenShelf/private-audio-error.log

If the drive is unmounted during startup, the service may restart until it becomes available. The login service is user-scoped and requires the owner to be logged in to macOS.

## Important technical and security notes

- Backend supports GET, HEAD, preflight OPTIONS and single-byte HTTP Range requests. There is no upload or delete API.
- Only the dedicated folder is scanned; symlinks and hidden files are ignored, and real paths are checked before serving.
- Library JSON contains opaque audio IDs, human-readable file titles, and logical folder collection names, but not disk paths.
- Top-level audio files become **Files on Mac mini**. Subfolders become separate collections named after their first subfolder.
- Supported file extensions are mp3, m4a, aac, wav, flac, ogg, opus. Safari codec support varies (MP3 and M4A are safest on iPhone).
- No album artwork, metadata scraping, or automatic remote downloading is included.
- Public HTTPS audiobook links continue working unchanged.
- The private gateway permits cross-origin catalog requests only from the published ListenShelf origin and localhost development origins. The CORS allowlist is not a substitute for Tailscale identity checking.
- The tailnet name and listening port may be learned by anyone reading a setup document, but that does not grant them Tailscale access. The audio itself is never committed.
- Client private URL and listening progress are stored in localStorage on each device; they are not synced or saved to GitHub.
- There is no offline audio download in this feature.
- Mac sleep, external drive power, and Tailscale connectivity can prevent remote playback while traveling.

## Safety boundary

The existing GitHub Pages workflow only deploys on main. The feature/private-tailnet-audio branch is for review and tests only. Do not merge or push main without explicit authorization.

Official documentation:
- https://tailscale.com/docs/features/tailscale-serve
- https://tailscale.com/docs/reference/tailscale-cli/serve
- https://tailscale.com/docs/features/access-control/grants/grants-explained

## Unified review notes

OpenClaw's library updates display each top-level file as its own collection, and group folders as books. A folder may have a cover.jpg and book.json chapter metadata (chapters: [{file, title, duration}] with duration in seconds). In a folder title, an em dash or en dash surrounded by spaces separates title and author. The optional LISTENSHELF_AUDIO_ORIGINS environment variable is a comma-separated list of additional exact origins for the gateway, such as a private HTTPS preview on port 8444. Restart only the audio gateway after changing this variable. Never use wildcard CORS. The private preview on HTTPS port 8444 can discover the sibling audio endpoint on 8443. Audio and metadata remain subject to the Tailscale identity check. The library footer's Deleted books section is device-local and does not remove files. Earlier instructions referring to the Private Audio category or Files on Mac mini group describe the older version; the current version lists personal recordings under Audiobooks and by book title.
