// Optional Mac launchd installer for ListenShelf's private audio gateway.
// Does not modify Tailscale Serve. Run:
// node scripts/install-private-audio-launchagent.mjs --login you@example.com
import { mkdir, stat, writeFile } from 'node:fs/promises'
import { spawnSync } from 'node:child_process'
import { homedir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const loginIndex = process.argv.indexOf('--login')
const login = loginIndex >= 0 ? process.argv[loginIndex + 1] : ''
if (!login || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(login)) {
  console.error('Usage: node scripts/install-private-audio-launchagent.mjs --login YOUR_TAILSCALE_EMAIL')
  process.exit(1)
}
if (process.platform !== 'darwin') {
  console.error('This installer runs only on macOS.')
  process.exit(1)
}

const audioDirectory = resolve(
  process.env.LISTENSHELF_AUDIO_DIR || '/Volumes/Storage Vault (External Drive)/ListenShelf Audio',
)
if (basename(audioDirectory) !== 'ListenShelf Audio') {
  console.error('Refusing to serve anything except a dedicated "ListenShelf Audio" folder.')
  process.exit(1)
}
try {
  if (!(await stat(audioDirectory)).isDirectory()) throw Error('Not a directory')
} catch {
  console.error('Audio directory is not mounted: ' + audioDirectory)
  process.exit(1)
}
const port = Number(process.env.LISTENSHELF_AUDIO_PORT || 48575)
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  console.error('Invalid LISTENSHELF_AUDIO_PORT')
  process.exit(1)
}

const project = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const agentPath = join(homedir(), 'Library', 'LaunchAgents', 'org.listenshelf.private-audio.plist')
const logDirectory = join(homedir(), 'Library', 'Logs', 'ListenShelf')
const escapeXml = (value) => String(value).replaceAll('&', '&amp;')
  .replaceAll('<', '&lt;').replaceAll('>', '&gt;')
  .replaceAll('"', '&quot;').replaceAll("'", '&apos;')
const plist = [
  '<?xml version="1.0" encoding="UTF-8"?>',
  '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
  '<plist version="1.0"><dict>',
  '  <key>Label</key><string>org.listenshelf.private-audio</string>',
  '  <key>ProgramArguments</key><array>',
  '    <string>' + escapeXml(process.execPath) + '</string>',
  '    <string>' + escapeXml(join(project, 'scripts', 'private-audio-server.mjs')) + '</string>',
  '  </array>',
  '  <key>WorkingDirectory</key><string>' + escapeXml(project) + '</string>',
  '  <key>EnvironmentVariables</key><dict>',
  '    <key>LISTENSHELF_AUDIO_DIR</key><string>' + escapeXml(audioDirectory) + '</string>',
  '    <key>LISTENSHELF_ALLOWED_TAILSCALE_LOGIN</key><string>' + escapeXml(login.toLowerCase()) + '</string>',
  '    <key>LISTENSHELF_AUDIO_PORT</key><string>' + port + '</string>',
  '  </dict>',
  '  <key>RunAtLoad</key><true/>',
  '  <key>KeepAlive</key><true/>',
  '  <key>StandardOutPath</key><string>' + escapeXml(join(logDirectory, 'private-audio.log')) + '</string>',
  '  <key>StandardErrorPath</key><string>' + escapeXml(join(logDirectory, 'private-audio-error.log')) + '</string>',
  '</dict></plist>',
].join('\n')

await mkdir(dirname(agentPath), { recursive: true })
await mkdir(logDirectory, { recursive: true })
try {
  await writeFile(agentPath, plist, { flag: 'wx', mode: 0o600 })
} catch (error) {
  if (error.code === 'EEXIST') {
    console.error('Existing LaunchAgent was NOT overwritten: ' + agentPath)
    process.exit(1)
  }
  throw error
}
const result = spawnSync('launchctl',
  ['bootstrap', 'gui/' + process.getuid(), agentPath], { encoding: 'utf8' })
if (result.status !== 0) {
  console.error('Plist saved, but launchctl bootstrap failed:')
  console.error(result.stderr || result.stdout || 'Unknown launchctl error')
  process.exitCode = 1
} else {
  console.log('ListenShelf gateway installed on localhost:' + port)
  console.log('Directory: ' + audioDirectory)
  console.log('Existing Tailscale Serve routes were NOT changed.')
  console.log('Next: inspect tailscale serve status before adding port 8443.')
}
