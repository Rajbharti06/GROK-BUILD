import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { cp, mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium } from 'playwright-core'

// Run after pnpm build. Never reset a developer's room or read their .env.
const root = await mkdtemp(join(tmpdir(), 'dispatch-ui-'))
const host = '127.0.0.1'
const button = (scope, name) => scope.getByRole('button', { name, exact: true })
const sunday = (page, version) =>
  page.frameLocator('iframe[title="v' + version + '"]').getByRole('row', { name: /Sunday/ })
const hero = (page, version) => page.frameLocator('iframe[title="v' + version + '"]').locator('#hero')
const background = (page, version) => hero(page, version).evaluate((element) => {
  const { backgroundColor, backgroundImage } = getComputedStyle(element)
  return { backgroundColor, backgroundImage }
})
const pinCard = (page, text) => page.locator('.feedback-item').filter({ hasText: text })

async function bookingLink(page, version) {
  const banner = hero(page, version)
  assert.equal(await banner.locator('a, button').count(), 1)
  const link = banner.getByRole('link', { name: 'Reserve a table', exact: true })
  assert.equal(await link.getAttribute('href'), '#booking')
  return link
}

async function attach(container, file) {
  await container.locator('input[type="file"]').setInputFiles(file)
  await container.locator('.attachment-preview').getByText(file.name, { exact: true }).waitFor()
}

async function postPin(client, version, label, target, text, file) {
  await button(client, 'Add pin').tap()
  // The overlay and iframe share an origin. Measure the live target at the phone's current layout.
  const position = await target.evaluate((element) => {
    const box = element.getBoundingClientRect()
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
  })
  await client.locator('.pin-overlay').tap({ position })
  await client.getByText('v' + version + ' · ' + label, { exact: true }).waitFor()
  await client.getByLabel('Pin comment').fill(text)
  if (file) await attach(client.locator('.pv-card'), file)
  await button(client, 'Post pin').tap()
}

// Generate small, decodable fixtures in the isolated browser. No camera, microphone or external files.
async function mediaFixtures(page) {
  await page.bringToFront()
  const { photo, video, replacement } = await page.evaluate(async () => {
    const canvas = Object.assign(document.createElement('canvas'), { width: 160, height: 90 })
    const ctx = canvas.getContext('2d')
    const draw = (color, x) => {
      ctx.fillStyle = color
      ctx.fillRect(0, 0, canvas.width, canvas.height)
      ctx.fillStyle = '#fff'
      ctx.fillRect(x, 30, 30, 30)
    }
    draw('#a23f36', 65)
    const photo = canvas.toDataURL('image/png').split(',')[1]
    async function capture(color) {
      const stream = canvas.captureStream(12)
      const recorder = new MediaRecorder(stream, { mimeType: 'video/webm;codecs=vp8' })
      const chunks = []
      recorder.ondataavailable = ({ data }) => chunks.push(data)
      const finished = new Promise((resolve, reject) => {
        recorder.onstop = resolve
        recorder.onerror = (event) => reject(event.error)
      })
      recorder.start()
      for (let frame = 0; frame < 10; frame++) {
        draw(color, frame * 12)
        await new Promise((resolve) => setTimeout(resolve, 90))
      }
      recorder.stop()
      await finished
      stream.getTracks().forEach((track) => track.stop())
      return new Blob(chunks, { type: recorder.mimeType })
    }
    // Check that Chrome can actually play each synthetic WebM before upload.
    // Retry only the local capture, never the app or its player.
    async function record(color) {
      for (let attempt = 1; attempt <= 3; attempt++) {
        const clip = await capture(color)
        const probe = document.createElement('video')
        probe.muted = true
        probe.src = URL.createObjectURL(clip)
        try {
          await new Promise((resolve, reject) => {
            const timeout = setTimeout(() => reject(new Error('WebM fixture did not advance')), 3000)
            probe.ontimeupdate = () => {
              if (probe.currentTime > 0.05 && probe.videoWidth === canvas.width && probe.videoHeight === canvas.height) {
                clearTimeout(timeout)
                resolve()
              }
            }
            probe.play().catch(error => { clearTimeout(timeout); reject(error) })
          })
          return [...new Uint8Array(await clip.arrayBuffer())]
        } catch (error) {
          if (attempt === 3) throw error
        } finally {
          probe.pause()
          URL.revokeObjectURL(probe.src)
        }
      }
    }
    return { photo, video: await record('#186b86'), replacement: await record('#8a4b99') }
  })
  return {
    photo: { name: 'outside.png', mimeType: 'image/png', buffer: Buffer.from(photo, 'base64') },
    video: { name: 'tour.webm', mimeType: 'video/webm', buffer: Buffer.from(video) },
    replacement: { name: 'patio.webm', mimeType: 'video/webm', buffer: Buffer.from(replacement) },
  }
}

async function checkUpload(client, origin, upload, file) {
  assert.equal(upload.name, file.name)
  assert.equal(upload.mime, file.mimeType)
  assert.equal(upload.size, file.buffer.length)
  assert.equal(upload.url, '/room/cafe/uploads/' + upload.id)
  const response = await client.request.get(origin + upload.url)
  assert.equal(response.status(), 200)
  assert.equal(Number(response.headers()['content-length']), file.buffer.length)
  assert.deepEqual(await response.body(), file.buffer)
  if (upload.kind === 'video') {
    const range = await client.request.get(origin + upload.url, { headers: { Range: 'bytes=8-39' } })
    assert.equal(range.status(), 206)
    assert.equal(range.headers()['content-range'], 'bytes 8-39/' + file.buffer.length)
    assert.deepEqual(await range.body(), file.buffer.subarray(8, 40))
  }
}

async function checkPlayback(client, version, upload) {
  const video = hero(client, version).locator('video')
  await client.bringToFront()
  await video.scrollIntoViewIfNeeded()
  // The hero appears before Chrome finishes loading its media in the new frame.
  const ready = (playing) => client.waitForFunction(({ n, playing }) => {
    const frame = document.querySelector('iframe[title="v' + n + '"]')
    const player = frame?.contentDocument?.querySelector('#hero video')
    if (player?.error) throw new Error('v' + n + ' video: ' + player.error.message)
    return player?.readyState >= 1 && (!playing || player.currentTime > 0.05)
  }, { n: version, playing }, { polling: 50 })
  await ready(false)
  await video.evaluate((player) => player.play())
  await ready(true)
  const properties = await video.evaluate((player) => ({
    path: new URL(player.currentSrc).pathname, muted: player.muted, controls: player.controls,
    width: player.videoWidth, height: player.videoHeight,
  }))
  assert.deepEqual(properties, { path: upload.url, muted: true, controls: true, width: 160, height: 90 })
}

async function checkMedia({ client, lead, origin, sends, roomState, versionHtml }) {
  const { photo, video, replacement } = await mediaFixtures(client)
  const prior = await versionHtml(6)
  const before = await background(client, 6)
  const start = sends.length
  const lane = (name) => lead.getByRole('region', { name, exact: true })
  const photoCard = (name) => lane(name).getByRole('button', { name: /\bv7\b/ }).filter({ hasText: 'K5' })

  async function checkApprovedCards() {
    await photoCard('Done').getByText(photo.name, { exact: true }).waitFor()
    await lane('Done').getByRole('button', { name: /\bv2\b/ }).waitFor()
    assert.doesNotMatch(await lane('To do').innerText(), /\bK5\b/)
    assert.doesNotMatch(await lane('In review').innerText(), /\bK5\b/)
  }

  async function checkVersion(n, upload) {
    await sunday(client, n).getByText('09:00–17:00').waitFor()
    await bookingLink(client, n)
    const state = await roomState()
    assert.equal(state.current, n)
    const check = state.checks.find((c) => c.kind === 'hero_media' && !c.supersededBy)
    assert.equal(check?.section, 'hero')
    assert.equal(check.expect.mediaId, upload.id)
    assert.equal(check.expect.mediaKind, upload.kind)
    assert.equal(state.versions[n].checks[check.id], 'pass')
    const label = upload.kind === 'image' ? 'Photo' : 'Video'
    await client.locator('.ledger li:not(.superseded)').getByText('Hero background · ' + label, { exact: true }).waitFor()
    assert.equal(await client.locator('.ledger [aria-label="pass"]').count(), 6)
    const style = await background(client, n)
    assert.equal(style.backgroundColor, before.backgroundColor)
    if (upload.kind === 'image') assert.ok(style.backgroundImage.includes(upload.url))
    else await checkPlayback(client, n, upload)
  }

  // A missing file must ask for an upload and allow the same text to be saved with a real photo.
  const text = 'i want this to be a photo of my cafe from outisde'
  assert.ok(await button(client, 'Approve v6').isEnabled())
  await postPin(client, 6, 'hero', hero(client, 6).locator('h1'), text)
  // The checks still pass on v6, but the client has requested a change to that exact page.
  const guidance = client.locator('.pin-approval-note')
  await guidance.waitFor()
  const reason = await guidance.innerText()
  assert.match(reason, /\bK5\b/)
  assert.match(reason, /\bv6\b/)
  assert.match(reason, /build|built/i)
  assert.equal(await client.locator('.ledger [aria-label="pass"]').count(), 5)
  assert.ok(await button(client, 'Approve v6').isDisabled())
  const blocked = await client.request.post(origin + '/room/cafe/actions', {
    data: { type: 'approve_version', version: 6, seenVersion: 6 },
  })
  assert.equal(blocked.status(), 409)
  assert.match((await blocked.json()).error, /pin|K5/i)
  assert.deepEqual((await roomState()).approvals.map((a) => a.version), [2])
  await button(pinCard(lead, text), 'Send to agents').click()
  const pin = pinCard(client, text)
  await button(pin, 'Revise pin').waitFor()
  assert.match(await pin.locator('.pin-reason').innerText(), /upload|attach|add (your|a|the) (image|photo)/i)
  assert.equal((await roomState()).current, 6)
  await button(pin, 'Revise pin').tap()
  assert.equal(await client.getByLabel('Revise pin K5', { exact: true }).inputValue(), text)
  await attach(client.locator('.pin-revision'), photo)
  await button(client, 'Save revision').tap()
  const leadPhoto = pinCard(lead, text).locator('.attachment-preview img')
  await leadPhoto.scrollIntoViewIfNeeded()
  assert.equal(await leadPhoto.evaluate(async (img) => { await img.decode(); return img.naturalWidth }), 160)
  const saved = (await roomState()).comments.find((comment) => comment.id === 'K5')
  assert.equal(saved.text, text)
  assert.equal(saved.attachment.kind, 'image')
  await checkUpload(client, origin, saved.attachment, photo)
  assert.ok(await button(client, 'Approve v6').isDisabled())
  await button(lead, 'Project board').click()
  await lane('To do').getByRole('button', { name: /\bK5\b/ }).waitFor()
  await button(lead, 'Preview').click()
  await button(pinCard(lead, text), 'Send to agents').click()
  await pin.getByText('resolved in v7 ✓', { exact: true }).waitFor()
  assert.deepEqual(sends.slice(start), ['K5', 'K5'])
  await checkVersion(7, saved.attachment)
  const photoPage = await versionHtml(7)

  // The same version card carries the pin through review and sign-off, including after reload.
  await button(lead, 'Project board').click()
  await photoCard('In review').getByText(photo.name, { exact: true }).waitFor()
  assert.doesNotMatch(await lane('To do').innerText(), /\bK5\b/)
  assert.equal(await photoCard('Done').count(), 0)
  await button(client, 'Approve v7').tap()
  await button(client, 'Approved v7').waitFor()
  await checkApprovedCards()
  assert.equal(new URL(lead.url()).hash, '#board')
  await lead.reload()
  await checkApprovedCards()
  await button(lead, 'Preview').click()

  // A request needs lead approval. A later pin can replace the clip directly.
  const composer = client.locator('.request-box')
  await composer.getByLabel('Ask for a change').fill('Use this video as the hero background')
  await attach(composer, video)
  await button(composer, 'Send request').tap()
  await lead.locator('.brief .attachment-preview video').waitFor()
  const tour = (await roomState()).brief.attachment
  assert.equal(tour.kind, 'video')
  await checkUpload(client, origin, tour, video)
  await button(lead, 'Approve & build').click()
  await checkVersion(8, tour)
  const videoPage = await versionHtml(8)

  const swap = 'Replace the hero video with this clip'
  await postPin(client, 8, 'hero', hero(client, 8).locator('h1'), swap, replacement)
  await pinCard(lead, swap).locator('.attachment-preview video').waitFor()
  const patio = (await roomState()).comments.find((comment) => comment.id === 'K6').attachment
  assert.equal(patio.kind, 'video')
  assert.notEqual(patio.id, tour.id)
  await checkUpload(client, origin, patio, replacement)
  const unrelated = 'Could we open at 08:00 on Sundays?'
  await postPin(client, 8, 'Sunday', sunday(client, 8).getByText('Sunday', { exact: true }), unrelated)
  await button(pinCard(lead, unrelated), 'Send to agents').waitFor()
  await button(pinCard(lead, swap), 'Send to agents').click()
  await pinCard(client, swap).getByText('resolved in v9 ✓', { exact: true }).waitFor()
  await checkVersion(9, patio)
  assert.deepEqual(sends.slice(start), ['K5', 'K5', 'K6'])
  const latest = await roomState()
  const pending = latest.comments.find((item) => item.id === 'K7')
  assert.equal(pending.status, 'open')
  assert.equal(pending.resolvedIn, undefined)
  assert.deepEqual(latest.approvals.map((a) => a.version), [2, 7])
  await button(lead, 'Project board').click()
  await lane('To do').getByRole('button', { name: /\bK7\b/ }).waitFor()
  await checkApprovedCards()
  await button(lead, 'Preview').click()
  assert.equal(await versionHtml(6), prior)
  assert.equal(await versionHtml(7), photoPage)
  assert.equal(await versionHtml(8), videoPage)
  await client.getByLabel('Preview version').selectOption('8')
  await checkPlayback(client, 8, tour)
}

let server, browser
try {
  for (const dir of ['room/src', 'room/seed', 'room/web', 'frontend/dist']) {
    await cp(new URL('../../' + dir, import.meta.url), join(root, dir), { recursive: true })
  }
  const probe = createServer().listen(0, host)
  await once(probe, 'listening')
  const { port } = probe.address()
  const origin = 'http://' + host + ':' + port
  await new Promise((resolve) => probe.close(resolve))
  server = spawn(process.execPath, ['room/src/server.mjs'], {
    cwd: root,
    env: { MOCK: 'true', ROOM_HOST: host, ROOM_PORT: String(port) },
    stdio: ['ignore', 'pipe', 'inherit'],
    windowsHide: true,
  })
  await Promise.race([
    once(server.stdout, 'data'),
    once(server, 'exit').then(() => { throw new Error('Room server exited before startup') }),
  ])

  browser = await chromium.launch({ channel: process.env.CHROME_CHANNEL || 'chrome' })
  const errors = []
  async function session(role, width, height, delayed = false) {
    const mobile = role === 'client'
    const context = await browser.newContext({ viewport: { width, height }, isMobile: mobile, hasTouch: mobile })
    // A build with VITE_ROOM_URL set must not send actions to another room.
    await context.route((url) => url.origin !== origin, (route) => route.abort())
    const page = await context.newPage()
    page.setDefaultTimeout(10000)
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('response', (res) => {
      if (delayed && res.status() === 409 && res.url() === origin + '/room/cafe/actions') return
      if (res.status() >= 400) errors.push(res.status() + ' ' + res.url())
    })
    await page.goto(origin + '/room/cafe?as=' + role)
    await sunday(page, delayed ? 1 : 0).getByText(delayed ? '09:00–14:00' : 'Closed').waitFor()
    return page
  }

  const client = await session('client', 390, 844)
  const lead = await session('lead', 1440, 900)
  const roomState = async () => (await client.request.get(origin + '/room/cafe')).json()
  const versionHtml = async (n) => {
    const response = await client.request.get(origin + '/room/cafe/v/' + n)
    assert.equal(response.status(), 200)
    return response.text()
  }
  assert.equal(await button(client, 'Reset demo').count(), 0)
  assert.equal(await lead.getByLabel('Ask for a change').count(), 0)
  await client.getByLabel('Ask for a change').fill('Make the headline bigger')
  await button(client, 'Send request').tap()
  await lead.locator('.review-panel').getByText(/^Needs a human:/).waitFor()
  assert.equal(await button(lead, 'Approve & build').count(), 0)

  const request = 'Open Sundays from 09:00 to 14:00 and add a Reserve a table button'
  await button(client, 'Use example').tap()
  assert.equal(await client.getByLabel('Ask for a change').inputValue(), request)
  assert.equal(await button(lead, 'Approve & build').count(), 0)
  await button(client, 'Send request').tap()
  await lead.getByText(request, { exact: true }).waitFor()
  const hours = lead.getByLabel('Sunday hours')
  assert.equal(await hours.inputValue(), '09:00–14:00')
  await hours.fill('09:00-13:00')
  await button(lead, 'Save hours').click()
  await lead.getByText('Sunday: 09:00–13:00', { exact: true }).waitFor()
  await hours.fill('09:00–14:00')
  await button(lead, 'Approve & build').click()

  const row = sunday(client, 1)
  await row.getByText('09:00–14:00').waitFor()
  assert.equal(await client.locator('iframe').getAttribute('sandbox'), 'allow-same-origin')
  // A third client really submits v1, but its request reaches the server after v2.
  // Delay only the request in transit. Both the conflict and its snapshot come from the server.
  const slow = await session('client', 390, 844, true)
  const endpoint = origin + '/room/cafe/actions'
  const { promise: held, resolve: release } = Promise.withResolvers()
  await slow.route(endpoint, async (route) => {
    await held
    await route.continue()
  })
  const posted = slow.waitForRequest(endpoint)
  const result = slow.waitForResponse(endpoint, { timeout: 30000 })
  await button(slow, 'Approve v1').tap()
  const pending = (await posted).postDataJSON()
  assert.equal(pending.type, 'approve_version')
  assert.equal(pending.seenVersion, 1)
  await postPin(client, 1, 'Sunday', row.getByText('Sunday', { exact: true }), 'Close at 16:00 instead.')
  await lead.getByText('Close at 16:00 instead.', { exact: true }).waitFor()
  await button(lead, 'Send to agents').click()

  await sunday(client, 2).getByText('09:00–16:00').waitFor()
  release()
  const response = await result
  assert.equal(response.status(), 409)
  const conflict = await response.json()
  assert.equal(conflict.room.current, 2)
  assert.deepEqual(conflict.room.approvals, [])
  await slow.getByRole('alert').filter({ hasText: /newer version/ }).waitFor()
  await sunday(slow, 2).getByText('09:00–16:00').waitFor()
  await slow.context().close()
  await client.getByText('Sunday closing time · 14:00 → 16:00').waitFor()
  await client.getByText(/replaced by C/).waitFor()
  await client.getByText('resolved in v2 ✓').waitFor()
  assert.equal(await client.locator('.ledger [aria-label="pass"]').count(), 4)
  await button(lead, 'Before / after').click()
  await sunday(lead, 1).getByText('09:00–14:00').waitFor()
  await sunday(lead, 2).getByText('09:00–16:00').waitFor()
  const preview = client.frameLocator('iframe[title="v2"]')
  await preview.getByRole('link', { name: 'Reserve a table' }).tap()
  await preview.locator('#booking').waitFor()
  await client.waitForFunction(() => document.querySelector('.pv-window').scrollTop > 0)
  await client.getByLabel('Preview version').selectOption('1')
  await sunday(client, 1).getByText('09:00–14:00').waitFor()
  assert.ok(await button(client, 'Approve v1').isDisabled())
  await client.getByRole('button', { name: /Review latest version/ }).tap()
  await button(client, 'Approve v2').tap()
  await lead.getByText('Signed off', { exact: true }).waitFor()
  assert.ok(await button(client, 'Approved v2').isDisabled())

  await button(lead, 'Project board').click()
  await lead.getByRole('region', { name: 'Done' }).getByRole('button', { name: /v2/ }).click()
  await button(lead, 'Activity').click()
  const log = await lead.getByRole('log').innerText()
  assert.match(log, /\[offline template\]/)
  assert.match(log, /Approved v2/)

  // A signed-off page can receive a new visual pin. One dispatch must produce a visible change.
  await button(lead, 'Preview').click()
  const sends = []
  lead.on('request', (req) => {
    if (req.url() !== endpoint || req.method() !== 'POST') return
    const action = req.postDataJSON()
    if (action.type === 'dispatch_comment') sends.push(action.commentId)
  })
  const green = 'rgb(6, 78, 59)'
  const original = await background(client, 2)
  assert.notEqual(original.backgroundColor, green)
  const signedPage = await versionHtml(2)
  const theme = 'make it look different and green'
  await postPin(client, 2, 'hero', hero(client, 2).locator('h1'), theme)
  await button(client, 'Pin K2 · hero').waitFor()
  await button(pinCard(lead, theme), 'Send to agents').click()
  await pinCard(client, theme).getByText('resolved in v3 ✓', { exact: true }).waitFor()
  await client.locator('.ledger').getByText('Hero theme · green', { exact: true }).waitFor()
  assert.deepEqual(sends, ['K2'])
  assert.equal(await button(lead, 'Send to agents').count(), 0)
  const themed = await background(client, 3)
  assert.equal(themed.backgroundColor, green)
  assert.equal(await client.locator('.ledger [aria-label="pass"]').count(), 5)
  const state = await roomState()
  const check = state.checks.find((c) => c.from === 'comment K2' && c.kind === 'section_theme')
  assert.equal(check?.section, 'hero')
  assert.equal(check.expect.theme, 'green')
  assert.equal(state.versions[3].checks[check.id], 'pass')
  const booking = await bookingLink(client, 3)
  await booking.tap()
  await client.waitForFunction(() => document.querySelector('.pv-window').scrollTop > 0)
  assert.equal(await versionHtml(2), signedPage)
  await client.getByLabel('Preview version').selectOption('2')
  assert.deepEqual(await background(client, 2), original)
  await button(client, 'Pin K2 · hero').tap()
  await client.locator('.pv-card').getByText('resolved in v3 ✓', { exact: true }).waitFor()
  await client.getByRole('button', { name: /Review latest version/ }).tap()

  // Unsupported instructions stay on the original pin and cannot be dispatched in a loop.
  const unsupported = 'Send me an invoice for the new opening hours'
  await postPin(client, 3, 'Sunday', sunday(client, 3).getByText('Sunday', { exact: true }), unsupported)
  const pendingPin = pinCard(lead, unsupported)
  await button(pendingPin, 'Send to agents').click()
  await pendingPin.getByText(/Revise this pin before sending it again/).waitFor()
  assert.equal(await button(lead, 'Send to agents').count(), 0)
  assert.equal(await client.getByLabel('Preview version').inputValue(), '3')
  assert.deepEqual(sends, ['K2', 'K3'])
  const plain = await lead.context().newPage()
  await plain.goto(origin + '/plain?as=lead')
  await plain.locator('#commentsCard').getByText('Revise pin', { exact: true }).waitFor()
  assert.equal(await plain.locator('[data-dispatch]').count(), 0)
  await plain.locator('#ledger').getByText('Hero theme · green', { exact: true }).waitFor()
  await plain.close()

  const revised = 'Close at 17:00 instead.'
  await button(pendingPin, 'Revise pin').click()
  await lead.getByLabel('Revise pin K3', { exact: true }).fill(revised)
  await button(lead, 'Save revision').click()
  await button(pinCard(lead, revised), 'Send to agents').click()
  await pinCard(client, revised).getByText('resolved in v4 ✓', { exact: true }).waitFor()
  await sunday(client, 4).getByText('09:00–17:00').waitFor()
  assert.deepEqual(await background(client, 4), themed)
  assert.equal(await client.locator('.ledger [aria-label="pass"]').count(), 5)
  assert.deepEqual(sends, ['K2', 'K3', 'K3'])

  // Undo the pinned field across an unrelated hours change. The source page closes at 16:00.
  const earlierPages = await Promise.all([0, 1, 2, 3, 4].map(versionHtml))
  const undo = 'reverse the previous one, so make the bg like it was before'
  await postPin(client, 4, 'hero', hero(client, 4).locator('h1'), undo)
  await button(client, 'Pin K4 · hero').waitFor()
  await button(pinCard(lead, undo), 'Send to agents').click()
  await pinCard(client, undo).getByText('resolved in v5 ✓', { exact: true }).waitFor()
  assert.deepEqual(sends, ['K2', 'K3', 'K3', 'K4'])
  await sunday(client, 5).getByText('09:00–17:00').waitFor()
  assert.deepEqual(await background(client, 5), original)
  await bookingLink(client, 5)
  const undone = await roomState()
  assert.equal(undone.comments.find((pin) => pin.id === 'K4')?.resolvedIn, 5)
  assert.equal(undone.versions[5].parent, 4)
  assert.equal(undone.versions[5].forComment, 'K4')
  const restore = undone.versions[5].restores[0]
  assert.equal(restore.version, 2)
  assert.equal(restore.field, 'Hero theme')
  assert.equal(restore.mode, 'undo')
  earlierPages.push(await versionHtml(5))

  const note = client.locator('.ledger .restore-note')
  await note.getByText('Hero theme restored from v2', { exact: true }).waitFor()
  await button(note, 'View v2').tap()
  await sunday(client, 2).getByText('09:00–16:00').waitFor()
  assert.deepEqual(await background(client, 2), original)
  await client.getByRole('button', { name: /Review latest version/ }).tap()
  await sunday(client, 5).getByText('09:00–17:00').waitFor()

  // A new brief redoes the background only, preserving the later hours and booking link.
  await client.getByLabel('Ask for a change').fill('redo the background')
  await button(client, 'Send request').tap()
  await button(lead, 'Approve & build').click()
  await sunday(client, 6).getByText('09:00–17:00').waitFor()
  await note.getByText(/Hero theme reapplied from v\d+/).waitFor()
  assert.deepEqual(await background(client, 6), themed)
  await bookingLink(client, 6)
  assert.equal(await client.locator('.ledger [aria-label="pass"]').count(), 5)
  const redone = await roomState()
  assert.equal(redone.versions[6].restores[0].mode, 'redo')
  assert.deepEqual(redone.approvals.map((entry) => entry.version), [2])
  for (const [n, html] of earlierPages.entries()) {
    assert.equal(await versionHtml(n), html, 'Undo or redo modified v' + n)
  }

  await checkMedia({ client, lead, origin, sends, roomState, versionHtml })
  await button(lead, 'Reset demo').click()
  await button(lead.getByRole('dialog'), 'Reset demo').click()
  await sunday(client, 0).getByText('Closed').waitFor()
  assert.equal(await client.getByLabel('Preview version').locator('option').count(), 1)
  // The unchanged-weekdays check blocks this edit. Retrying must keep the original version.
  await client.getByLabel('Ask for a change').fill('Open Monday from 07:00 to 15:00')
  await button(client, 'Send request').tap()
  await button(lead, 'Approve & build').click()
  await lead.locator('.warning').getByText(/Monday changed/).waitFor()
  await button(lead, 'Retry').click()
  await button(lead, 'Retry').waitFor()
  assert.equal(await client.getByLabel('Preview version').inputValue(), '0')
  assert.deepEqual(errors, [])
  console.log('Passed mobile client, desktop lead, delayed and open-pin approvals (409), board sign-off and reload, green hero, pin revision, undo/redo, media uploads and playback, reset and blocked retry.')
} finally {
  await browser?.close()
  if (server?.kill()) await once(server, 'exit')
  await rm(root, { force: true, recursive: true, maxRetries: 3 })
}
