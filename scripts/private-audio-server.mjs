// ListenShelf private audio gateway.
// Intended to run ONLY on 127.0.0.1 behind Tailscale Serve (not Funnel).
// No third-party dependencies. Requires Node.js 24+ for this project.
import { createServer } from 'node:http'
import { createHash } from 'node:crypto'
import { constants as fsConstants } from 'node:fs'
import { open, readdir, realpath } from 'node:fs/promises'
import { basename, extname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const AUDIO_MIME = new Map([
  ['.mp3', 'audio/mpeg'],
  ['.m4a', 'audio/mp4'],
  ['.aac', 'audio/aac'],
  ['.wav', 'audio/wav'],
  ['.flac', 'audio/flac'],
  ['.ogg', 'audio/ogg'],
  ['.opus', 'audio/ogg'],
])
const DEFAULT_ORIGINS = [
  'https://exitramp505.github.io',
  'http://localhost:5173',
  'http://127.0.0.1:5173',
]
const MAX_TRACKS = 3000
const MAX_DEPTH = 6

function inside(root, target) {
  const rel = relative(root, target)
  return rel === '' || (rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel))
}

function titleFor(filename) {
  return basename(filename, extname(filename))
    .replace(/[_]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim() || 'Untitled recording'
}

function sendJson(res, status, data, head = false) {
  const body = JSON.stringify(data)
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  })
  res.end(head ? undefined : body)
}

function parseRange(value, size) {
  if (!value) return { start: 0, end: size - 1, partial: false }
  const match = /^bytes=(\d*)-(\d*)$/.exec(value)
  if (!match || (!match[1] && !match[2]) || size === 0) return null

  let start
  let end
  if (!match[1]) {
    const suffix = Number(match[2])
    if (!Number.isSafeInteger(suffix) || suffix <= 0) return null
    start = Math.max(0, size - suffix)
    end = size - 1
  } else {
    start = Number(match[1])
    end = match[2] ? Number(match[2]) : size - 1
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end)) return null
    if (start >= size || end < start) return null
    end = Math.min(end, size - 1)
  }
  return { start, end, partial: true }
}

export async function createAudioServer({
  directory,
  allowedLogin,
  origins = DEFAULT_ORIGINS,
} = {}) {
  if (!directory) throw new Error('Set LISTENSHELF_AUDIO_DIR to the dedicated audio folder.')
  if (!allowedLogin || !String(allowedLogin).trim()) {
    throw new Error('Set LISTENSHELF_ALLOWED_TAILSCALE_LOGIN to your Tailscale user login.')
  }
  const root = await realpath(resolve(directory))
  const login = String(allowedLogin).trim().toLowerCase()
  const allowedOrigins = new Set(origins)
  let audioById = new Map()

  async function scan() {
    const metadata = new Map()
    const groups = new Map()
    const files = new Map()

    async function walk(dir, depth) {
      if (depth > MAX_DEPTH || files.size >= MAX_TRACKS) return
      const entries = await readdir(dir, { withFileTypes: true })
      entries.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }))
      for (const entry of entries) {
        if (files.size >= MAX_TRACKS) break
        if (entry.name.startsWith('.') || entry.isSymbolicLink()) continue
        const path = join(dir, entry.name)
        if (entry.isDirectory()) {
          if (depth < MAX_DEPTH) await walk(path, depth + 1)
          continue
        }
        if (!entry.isFile()) continue
        const ext = extname(entry.name).toLowerCase()
        if (!AUDIO_MIME.has(ext)) continue
        const real = await realpath(path)
        if (!inside(root, real)) continue
        const rel = relative(root, path)
        const id = createHash('sha256').update(rel).digest('hex').slice(0, 24)
        const folder = rel.includes(sep) ? rel.split(sep)[0] : ''
        const groupId = createHash('sha256').update(folder || 'file:' + rel).digest('hex').slice(0, 16)
        if (!groups.has(groupId)) {
          const group = { id: groupId, title: folder || titleFor(entry.name), tracks: [] }
          if (folder) {
            const cover = join(root, folder, 'cover.jpg')
            try {
              const realCover = await realpath(cover)
              if (inside(root, realCover)) {
                const handle = await open(cover, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW | fsConstants.O_NONBLOCK)
                try {
                  const info = await handle.stat()
                  if (info.isFile() && info.size <= 5 * 1024 * 1024) {
                    group.artworkId = createHash('sha256').update(relative(root, cover)).digest('hex').slice(0, 24)
                    files.set(group.artworkId, { path: cover, type: 'image/jpeg' })
                  }
                } finally { await handle.close() }
              }
            } catch { /* Missing or unsafe cover: retain the normal placeholder. */ }
          }
          groups.set(groupId, group)
        }
        if (folder && !metadata.has(groupId)) {
          const entries = new Map()
          try {
            const path = join(root, folder, 'book.json')
            if (inside(root, await realpath(path))) {
              const h = await open(path, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW | fsConstants.O_NONBLOCK)
              try {
                const st = await h.stat()
                if (st.isFile() && st.size < 1024 * 1024) {
                  const data = JSON.parse(await h.readFile('utf8'))
                  for (const c of data.chapters ?? []) if (typeof c.file === 'string' && typeof c.title === 'string' && c.title.trim() && Number.isFinite(c.duration) && c.duration > 0)
                    entries.set(c.file, { title: c.title.slice(0,200), duration: c.duration })
                }
              } finally { await h.close() }
            }
          } catch { /* Optional conversion metadata; existing books remain playable. */ }
          metadata.set(groupId, entries)
        }
        groups.get(groupId).tracks.push({ id, title: titleFor(entry.name), ...metadata.get(groupId)?.get(relative(join(root, folder), path)) })
        files.set(id, { path, type: AUDIO_MIME.get(ext) })
      }
    }

    await walk(root, 0)
    audioById = files
    return [...groups.values()].sort((a, b) => a.title.localeCompare(b.title))
  }

  async function serveAudio(req, res, id) {
    if (!audioById.has(id)) await scan()
    const entry = audioById.get(id)
    if (!entry) return sendJson(res, 404, { error: 'Recording not found' }, req.method === 'HEAD')

    let file
    try {
      const real = await realpath(entry.path)
      if (!inside(root, real)) return sendJson(res, 403, { error: 'Recording outside audio directory' })
      // Reject symlinks at the final path component even if a file was swapped since scanning.
      file = await open(entry.path, fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW || 0))
      const info = await file.stat()
      if (!info.isFile()) {
        await file.close()
        return sendJson(res, 404, { error: 'Not a regular file' })
      }
      const size = info.size
      const range = parseRange(req.headers.range, size)
      if (!range) {
        await file.close()
        res.writeHead(416, {
          'Content-Range': 'bytes */' + size,
          'Accept-Ranges': 'bytes',
          'Cache-Control': 'no-store',
        })
        return res.end()
      }
      const length = range.partial ? range.end - range.start + 1 : size
      const headers = {
        'Content-Type': entry.type,
        'Content-Length': length,
        'Accept-Ranges': 'bytes',
        'Cache-Control': 'private, no-store',
        'X-Content-Type-Options': 'nosniff',
      }
      if (range.partial) headers['Content-Range'] =
        'bytes ' + range.start + '-' + range.end + '/' + size
      res.writeHead(range.partial ? 206 : 200, headers)
      if (req.method === 'HEAD' || size === 0) {
        await file.close()
        return res.end()
      }
      const stream = file.createReadStream({ start: range.start, end: range.end, autoClose: true })
      stream.on('error', (error) => {
        console.error('Private audio stream error:', error.message)
        res.destroy()
      })
      res.on('close', () => stream.destroy())
      stream.pipe(res)
    } catch (error) {
      if (file) await file.close().catch(() => {})
      if (error.code === 'ENOENT' || error.code === 'ELOOP') {
        return sendJson(res, 404, { error: 'Recording unavailable' })
      }
      throw error
    }
  }

  const server = createServer(async (req, res) => {
    try {
      const origin = req.headers.origin
      if (origin && !allowedOrigins.has(origin)) {
        return sendJson(res, 403, { error: 'Origin not allowed' })
      }
      if (origin) {
        res.setHeader('Access-Control-Allow-Origin', origin)
        res.setHeader('Vary', 'Origin')
        res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS')
        res.setHeader('Access-Control-Allow-Headers', 'Range')
        res.setHeader('Access-Control-Expose-Headers', 'Accept-Ranges, Content-Length, Content-Range')
      }
      if (req.method === 'OPTIONS') {
        res.writeHead(204, { 'Cache-Control': 'no-store' })
        return res.end()
      }
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        return sendJson(res, 405, { error: 'Method not allowed' })
      }
      const path = new URL(req.url || '/', 'http://localhost').pathname
      if (path === '/health') return sendJson(res, 200, { status: 'ok' }, req.method === 'HEAD')

      // Tailscale Serve strips spoofed incoming headers and adds authenticated identity.
      // This service must remain bound to localhost and must never be exposed with Funnel.
      const requester = String(req.headers['tailscale-user-login'] || '').trim().toLowerCase()
      if (requester !== login) {
        return sendJson(res, 403, { error: 'Tailscale identity not authorized' }, req.method === 'HEAD')
      }
      if (path === '/api/library') {
        const collections = await scan()
        return sendJson(res, 200, { version: 1, collections }, req.method === 'HEAD')
      }
      if (path.startsWith('/api/audio/')) {
        const id = path.slice('/api/audio/'.length)
        if (!/^[0-9a-f]{24}$/.test(id)) return sendJson(res, 404, { error: 'Unknown recording' })
        return serveAudio(req, res, id)
      }
      return sendJson(res, 404, { error: 'Not found' })
    } catch (error) {
      console.error('Private audio request error:', error.message)
      if (res.headersSent) res.destroy()
      else sendJson(res, 503, { error: 'Audio storage temporarily unavailable' })
    }
  })

  return { server, scan }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.LISTENSHELF_AUDIO_PORT || 48575)
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    console.error('Invalid LISTENSHELF_AUDIO_PORT.')
    process.exitCode = 1
  } else {
    createAudioServer({
      directory: process.env.LISTENSHELF_AUDIO_DIR,
      allowedLogin: process.env.LISTENSHELF_ALLOWED_TAILSCALE_LOGIN,
      origins: [...DEFAULT_ORIGINS, ...(process.env.LISTENSHELF_AUDIO_ORIGINS || '').split(',').map((value) => value.trim()).filter(Boolean)],
    }).then(({ server }) => {
      server.listen(port, '127.0.0.1', () =>
        console.log('ListenShelf private audio listening on 127.0.0.1:' + port))
    }).catch((error) => {
      console.error(error.message)
      process.exitCode = 1
    })
  }
}
