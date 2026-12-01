import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, symlink, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createAudioServer } from './private-audio-server.mjs'

test('ListenShelf private audio gateway', async (t) => {
  const temporary = await mkdtemp(join(tmpdir(), 'listenshelf-audio-test-'))
  const root = join(temporary, 'Audio')
  await mkdir(join(root, 'Sermons'), { recursive: true })
  await writeFile(join(root, 'Chapter_01.mp3'), Buffer.from('0123456789'))
  await writeFile(join(root, 'Sermons', 'Recording_02.m4a'), Buffer.from('abcdefgh'))
  await writeFile(join(root, 'Sermons', 'cover.jpg'), Buffer.from([255,216,255,217]))
  const secret = join(temporary, 'outside.mp3')
  await writeFile(secret, 'NEVER_EXPOSE')
  await symlink(secret, join(root, 'unsafe.mp3'))

  const { server } = await createAudioServer({
    directory: root,
    allowedLogin: 'owner@example.com',
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve))
    await rm(temporary, { recursive: true, force: true })
  })
  const origin = 'http://127.0.0.1:' + server.address().port
  const headers = {
    'Tailscale-User-Login': 'owner@example.com',
    'Origin': 'https://exitramp505.github.io',
  }

  await t.test('refuses unauthenticated requests', async () => {
    assert.equal((await fetch(origin + '/api/library')).status, 403)
    assert.equal((await fetch(origin + '/api/library', {
      headers: { 'Tailscale-User-Login': 'someoneelse@example.com' },
    })).status, 403)
  })

  await t.test('rejects untrusted website origins', async () => {
    const response = await fetch(origin + '/api/library', {
      headers: { ...headers, Origin: 'https://not-the-app.example' },
    })
    assert.equal(response.status, 403)
  })

  let recordingId
  await t.test('lists only eligible media and hides disk paths', async () => {
    const response = await fetch(origin + '/api/library', { headers })
    assert.equal(response.status, 200)
    assert.equal(response.headers.get('access-control-allow-origin'), headers.Origin)
    const payload = await response.json()
    assert.equal(payload.version, 1)
    const art = payload.collections.find(book => book.title === 'Sermons').artworkId
    assert.match(art, /^[0-9a-f]{24}$/)
    assert.equal((await fetch(origin + '/api/audio/' + art)).status, 403)
    const cover = await fetch(origin + '/api/audio/' + art, { headers })
    assert.equal(cover.headers.get('content-type'), 'image/jpeg')
    assert.equal((await cover.arrayBuffer()).byteLength, 4)
    assert.equal(payload.collections.length, 2)
    assert.ok(payload.collections.some(book => book.title === 'Chapter 01' && book.tracks.length === 1))
    assert.ok(payload.collections.some(book => book.title === 'Sermons'))
    assert.ok(!payload.collections.some(book => book.title === 'Files on Mac mini'))
    const tracks = payload.collections.flatMap((collection) => collection.tracks)
    assert.equal(tracks.length, 2)
    assert.equal(tracks.some((track) => track.title === 'unsafe'), false)
    recordingId = tracks.find((track) => track.title === 'Chapter 01').id
    assert.match(recordingId, /^[0-9a-f]{24}$/)
    assert.equal(JSON.stringify(payload).includes(temporary), false)
  })

  await t.test('streams full file and supports seeking', async () => {
    const url = origin + '/api/audio/' + recordingId
    const full = await fetch(url, { headers })
    assert.equal(full.status, 200)
    assert.equal(full.headers.get('content-type'), 'audio/mpeg')
    assert.equal(full.headers.get('accept-ranges'), 'bytes')
    assert.equal(await full.text(), '0123456789')

    const piece = await fetch(url, { headers: { ...headers, Range: 'bytes=2-5' } })
    assert.equal(piece.status, 206)
    assert.equal(piece.headers.get('content-range'), 'bytes 2-5/10')
    assert.equal(await piece.text(), '2345')

    const suffix = await fetch(url, { headers: { ...headers, Range: 'bytes=-3' } })
    assert.equal(suffix.status, 206)
    assert.equal(await suffix.text(), '789')

    const head = await fetch(url, { method: 'HEAD', headers: { ...headers, Range: 'bytes=0-1' } })
    assert.equal(head.status, 206)
    assert.equal(head.headers.get('content-length'), '2')

    const invalid = await fetch(url, { headers: { ...headers, Range: 'bytes=100-' } })
    assert.equal(invalid.status, 416)
    assert.equal(invalid.headers.get('content-range'), 'bytes */10')
  })

  await t.test('blocks unknown IDs and non-read methods', async () => {
    assert.equal((await fetch(origin + '/api/audio/000000000000000000000000', { headers })).status, 404)
    assert.equal((await fetch(origin + '/api/library', { method: 'POST', headers })).status, 405)
  })
})
