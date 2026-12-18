import assert from 'node:assert/strict'
import { once } from 'node:events'
import { readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { extname, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { chromium } from 'playwright-core'

// Exercise the built site under the actual project path. No room server, API, or SPA fallback.
const dist = fileURLToPath(new URL('../dist-demo/', import.meta.url))
const mount = '/GROK-BUILD/'
const host = '127.0.0.1'
const mime = {
  '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.woff2': 'font/woff2',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.webp': 'image/webp', '.jpg': 'image/jpeg',
}
const errors = []
// Chromium can cancel in-flight copies of the same logo or background on
// navigation. Verify that every such URL also finished successfully.
const canceledImages = new Set()
const loadedImages = new Set()
const server = createServer(async (req, res) => {
  try {
    const path = decodeURIComponent(new URL(req.url, 'http://' + host).pathname)
    const file = resolve(dist, path.slice(mount.length) || 'index.html')
    const type = mime[extname(file)]
    if (req.method !== 'GET' || !path.startsWith(mount) || !file.startsWith(dist) || !type) {
      throw new Error('Not a static asset')
    }
    const body = await readFile(file)
    res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-store' }).end(body)
  } catch {
    errors.push(req.method + ' ' + req.url)
    res.writeHead(404).end()
  }
})
server.listen(0, host)
await once(server, 'listening')
const origin = 'http://' + host + ':' + server.address().port
const portable = process.argv.includes('--portable')
const site = portable ? pathToFileURL(resolve(dist, '../.qa/Dispatch-Hive.html')).href : origin + mount
let browser

async function session(options) {
  const context = await browser.newContext({ ...options, serviceWorkers: 'block' })
  context.setDefaultTimeout(10000)
  context.on('page', (page) => page.on('pageerror', (err) => errors.push(err.message)))
  context.on('response', response => {
    if (response.status() >= 400) errors.push(response.status() + ' ' + response.url())
  })
  context.on('requestfinished', request => {
    if (request.resourceType() === 'image') loadedImages.add(request.url())
  })
  context.on('requestfailed', request => {
    const message = request.failure().errorText
    if (message === 'net::ERR_ABORTED' && request.resourceType() === 'image' && request.url().startsWith(site)) {
      canceledImages.add(request.url())
    } else errors.push(message + ' ' + request.url())
  })
  await context.routeWebSocket(/.*/, (socket) => {
    errors.push('WebSocket ' + socket.url())
    return socket.close()
  })
  await context.route('**/*', (route) => {
    const url = new URL(route.request().url())
    if (url.href.startsWith(site) || ['blob:', 'data:', 'about:'].includes(url.protocol)) return route.continue()
    errors.push('Outside project ' + url.href)
    return route.abort()
  })
  return context
}

const button = (scope, name) => scope.getByRole('button', { name, exact: true })
const guide = (page, name) => button(page.locator('.demo-guide'), name)
const frame = (page, n) => page.frameLocator('iframe[title="v' + n + '"]')
async function sunday(page, n, hours) {
  await frame(page, n).getByRole('row', { name: /Sunday/ }).getByText(hours, { exact: true }).waitFor()
  await page.waitForFunction(version => {
    const iframe = document.querySelector('iframe[title="v' + version + '"]')
    return iframe?.contentDocument?.readyState === 'complete' && iframe.clientHeight > 450
  }, n)
  // Seeing a table row alone doesn't prove the relative image paths work.
  await frame(page, n).locator('#hero').evaluate(async hero => {
    const image = new Image()
    image.src = getComputedStyle(hero).backgroundImage.match(/url\("([^"]+)"\)/)[1]
    await image.decode()
    if (!image.naturalWidth) throw new Error('Empty banner')
  })
}

async function switchTo(page, role) {
  await guide(page, 'Switch to ' + role).click()
  await page.locator('.project .role').filter({ hasText: new RegExp(role, 'i') }).waitFor()
  assert.equal(new URL(page.url()).searchParams.get('as'), role)
}

async function done(page) {
  const lane = (name) => page.getByRole('region', { name, exact: true })
  await lane('Done').getByRole('button', { name: /\bv2\b/ }).filter({ hasText: /\bK1\b/ }).waitFor()
  assert.doesNotMatch(await lane('To do').innerText(), /\bK1\b/)
  assert.doesNotMatch(await lane('In review').innerText(), /\bK1\b/)
  assert.equal(new URL(page.url()).hash, '#board')
}

async function checkBanner(client, lead, version, label) {
  const box = client.locator('.request-box')
  const dimensions = (image) => image.evaluate(async (img) => {
    await img.decode()
    return [img.naturalWidth, img.naturalHeight]
  })
  const image = box.locator('.attachment-preview img')
  const expected = await dimensions(image)
  const name = await image.getAttribute('alt')
  await button(box, 'Send request').click()
  assert.deepEqual(await dimensions(lead.locator('.brief').getByAltText(name, { exact: true })), expected)
  await button(lead, 'Approve & build').click()
  await sunday(client, version, '09:00–16:00')
  await client.reload()
  await client.locator('.ledger li:not(.superseded)').getByText('Hero background · ' + label, { exact: true }).waitFor()
  const size = await frame(client, version).locator('#hero').evaluate(async (hero) => {
    const image = new Image()
    image.src = getComputedStyle(hero).backgroundImage.match(/url\("([^"]+)"\)/)[1]
    await image.decode()
    return [image.naturalWidth, image.naturalHeight]
  })
  assert.deepEqual(size, expected)
}

try {
  browser = await chromium.launch({ channel: process.env.CHROME_CHANNEL || 'chrome' })
  const context = await session({ viewport: { width: 1440, height: 900 } })
  const page = await context.newPage()
  await page.goto(site)
  await sunday(page, 0, 'Closed')
  await page.locator('.project .role').filter({ hasText: /Client/ }).waitFor()
  await page.locator('.brand img').evaluate(logo => logo.decode())
  // Inspect the actual animated files and ensure reduced motion selects stills.
  await guide(page, 'Meet the hive').click()
  const profile = page.getByRole('dialog', { name: 'Meet the hive' })
  for (const [label, art] of Object.entries({ Pip: 'wave', Atlas: 'caller', Nova: 'coder', Echo: 'queen', Fixer: 'sunglasses' })) {
    await button(profile, label).click()
    const portrait = profile.locator('.hive-portrait img')
    const animated = await portrait.evaluate(async img => { await img.decode(); return img.currentSrc })
    const bytes = portable ? Buffer.from(animated.split(',')[1], 'base64') :
      await readFile(resolve(dist, 'images/bees', art + '-bee-animated.webp'))
    if (!portable) assert.equal(animated, site + 'images/bees/' + art + '-bee-animated.webp')
    assert.ok(bytes.includes(Buffer.from('ANIM')) && bytes.includes(Buffer.from('ANMF')))
  }
  await button(profile, 'Close').click()
  const [lead] = await Promise.all([
    context.waitForEvent('page'),
    page.getByRole('link', { name: 'Open lead view' }).click(),
  ])
  await sunday(lead, 0, 'Closed')
  assert.equal(lead.url(), site + '?as=lead')

  // Complete the guided loop in the original tab. Observe changes live from the other tab.
  await guide(page, 'Send example').click()
  await lead.getByText('Open Sundays from 09:00 to 14:00 and add a Reserve a table button', { exact: true }).waitFor()
  assert.equal(await lead.getByLabel('Sunday hours').inputValue(), '09:00–14:00')
  await switchTo(page, 'lead')
  await button(page, 'Approve & build').click()
  await sunday(lead, 1, '09:00–14:00')
  await switchTo(page, 'client')
  await sunday(page, 1, '09:00–14:00')
  await guide(page, 'Add Sunday pin').click()
  await lead.locator('.feedback-item').getByText('Close at 16:00 instead.', { exact: true }).waitFor()
  assert.ok(await button(page, 'Approve v1').isDisabled())
  await switchTo(page, 'lead')
  await button(page, 'Send to agents').click()
  await sunday(lead, 2, '09:00–16:00')
  await button(lead, 'Before / after').click()
  await sunday(lead, 1, '09:00–14:00')
  await sunday(lead, 2, '09:00–16:00')
  await button(lead, 'Before / after').click()
  await switchTo(page, 'client')
  await sunday(page, 2, '09:00–16:00')
  assert.equal(await frame(page, 2).getByRole('link', { name: 'Reserve a table' }).getAttribute('href'), '#booking')
  assert.equal(await page.locator('.ledger [aria-label="pass"]').count(), 4)
  await page.getByText('resolved in v2 ✓', { exact: true }).waitFor()
  await button(page, 'Approve v2').click()
  await lead.getByText('Signed off', { exact: true }).waitFor()
  await guide(page, 'See board').click()
  await page.locator('.hive-seal').getByText('4 checks passed').waitFor()
  await done(page)
  await page.reload()
  await done(page)
  await page.locator('.brand img').evaluate(logo => logo.decode())

  // Another visitor starts at v0, even while the first visitor has a signed-off v2.
  const phone = await session({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, reducedMotion: 'reduce' })
  const mobile = await phone.newPage()
  await mobile.goto(site + '?as=client')
  await sunday(mobile, 0, 'Closed')
  assert.equal(await button(mobile, 'Phone preview').getAttribute('aria-pressed'), 'true')
  assert.ok(await mobile.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  await guide(mobile, 'Meet the hive').tap()
  const still = await mobile.locator('.hive-portrait img').evaluate(async img => {
    await img.decode()
    return img.currentSrc
  })
  if (portable) assert.ok(!Buffer.from(still.split(',')[1], 'base64').includes(Buffer.from('ANIM')))
  else assert.equal(still, site + 'images/bees/wave-bee.webp')
  await button(mobile.getByRole('dialog'), 'Close').tap()
  await guide(mobile, 'Send example').tap()
  await switchTo(mobile, 'lead')
  await button(mobile, 'Approve & build').tap()
  await sunday(mobile, 1, '09:00–14:00')
  await switchTo(mobile, 'client')
  await guide(mobile, 'Add Sunday pin').tap()
  await button(mobile, 'Withdraw pin').waitFor()
  assert.ok(await button(mobile, 'Approve v1').isDisabled())
  await button(mobile, 'Withdraw pin').tap()
  await mobile.getByText('closed by Lena', { exact: true }).waitFor()
  assert.ok(await button(mobile, 'Approve v1').isEnabled())
  await mobile.getByLabel('Ask for a change').fill('Open Monday from 07:00 to 15:00')
  await button(mobile, 'Send request').tap()
  await switchTo(mobile, 'lead')
  await button(mobile, 'Approve & build').tap()
  await mobile.locator('.guide-bee [data-bee="Fixer"]').waitFor()
  await button(mobile, 'Discard plan').tap()
  await guide(mobile, 'Switch to client').waitFor()
  await button(mobile, 'Discard plan').waitFor({ state: 'hidden' })
  await switchTo(mobile, 'client')
  assert.ok(await button(mobile, 'Approve v1').isEnabled())
  await done(page)
  await mobile.locator('.brand img').evaluate(logo => logo.decode())
  await phone.close()

  // Attachments should survive role changes, cross-tab review, and full reloads.
  await button(page, 'Preview').click()
  await sunday(page, 2, '09:00–16:00')
  const png = await page.evaluate(() => {
    const canvas = Object.assign(document.createElement('canvas'), { width: 160, height: 90 })
    canvas.getContext('2d').fillRect(0, 0, 160, 90)
    return canvas.toDataURL('image/png').split(',')[1]
  })
  const request = page.locator('.request-box')
  await request.locator('input[type="file"]').setInputFiles({
    name: 'banner.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64'),
  })
  await checkBanner(page, lead, 3, 'Photo')
  await button(request, 'Use sample illustration').click()
  await checkBanner(page, lead, 4, 'Grok illustration')

  await guide(page, 'Start over').click()
  await button(page.getByRole('dialog'), 'Reset demo').click()
  await sunday(lead, 0, 'Closed')
  await sunday(page, 0, 'Closed')
  await page.locator('.brand img').evaluate(logo => logo.decode())
  await page.reload()
  await sunday(page, 0, 'Closed')
  assert.equal(await page.getByLabel('Preview version').locator('option').count(), 1)
  await guide(page, 'Send example').waitFor()
  for (const url of canceledImages) assert.ok(loadedImages.has(url), 'Image never finished loading: ' + url)
  assert.deepEqual(errors, [])
  console.log('Passed animated hive, reduced motion, discard, withdrawal, guided sign-off, synced tabs, comparison, board reload, phone isolation, banners and reset.')
} catch (error) {
  if (errors.length) console.error('Browser or static site errors:', errors)
  throw error
} finally {
  await browser?.close()
  await new Promise((resolve) => server.close(resolve))
}
