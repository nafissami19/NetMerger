// End-to-end tests for the download engine. They run against a local HTTP server and use
// 127.0.0.x loopback addresses as stand-in network adapters.
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { build } from 'esbuild'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const MB = 1024 * 1024
const body = randomBytes(20 * MB)
const sha = (b) => createHash('sha256').update(b).digest('hex')
const bodySha = sha(body)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

let tmp, server, base, engine
const hits = [] // { path, ip, range }
const truncated = new Set()

function sendRange(req, res, { delayMs = 0, headers = {} } = {}) {
  const m = /bytes=(\d+)-(\d+)?/.exec(req.headers.range || '')
  const start = m ? Number(m[1]) : 0
  const end = m ? Math.min(Number(m[2] ?? body.length - 1), body.length - 1) : body.length - 1
  res.writeHead(m ? 206 : 200, {
    'Content-Length': end - start + 1,
    'Accept-Ranges': 'bytes',
    ...(m ? { 'Content-Range': `bytes ${start}-${end}/${body.length}` } : {}),
    ...headers
  })
  if (!delayMs) return res.end(body.subarray(start, end + 1))
  let pos = start
  const pump = () => {
    if (res.destroyed) return
    if (pos > end) return res.end()
    const next = Math.min(pos + 256 * 1024, end + 1)
    res.write(body.subarray(pos, next))
    pos = next
    setTimeout(pump, delayMs)
  }
  pump()
}

function handler(req, res) {
  const p = new URL(req.url, 'http://x').pathname
  const ip = req.socket.remoteAddress.replace('::ffff:', '')
  hits.push({ path: p, ip, range: req.headers.range })
  const isProbe = req.headers.range === 'bytes=0-0'

  if (p.startsWith('/ok')) return sendRange(req, res)
  if (p.startsWith('/slow')) return sendRange(req, res, { delayMs: 60 })
  if (p.startsWith('/stall')) return ip === '127.0.0.3' ? undefined : sendRange(req, res)
  if (p.startsWith('/liar') && !isProbe) {
    // Advertises ranges but answers every real request with the complete file.
    res.writeHead(200, { 'Content-Length': body.length })
    return res.end(body)
  }
  if (p.startsWith('/liar')) return sendRange(req, res)
  if (p.startsWith('/flaky')) {
    // Drop the first connection of every chunk; a chunk is identified by its last byte
    const key = p + req.headers.range?.split('-')[1]
    if (!isProbe && !truncated.has(key)) {
      truncated.add(key)
      const from = Number(/bytes=(\d+)/.exec(req.headers.range)[1])
      res.writeHead(206, {
        'Content-Length': 5 * MB,
        'Content-Range': `${req.headers.range.replace('=', ' ')}/${body.length}`
      })
      res.write(body.subarray(from, from + 1000))
      return setTimeout(() => res.destroy(), 50)
    }
    return sendRange(req, res)
  }
  if (p.startsWith('/expired')) {
    if (isProbe) return sendRange(req, res)
    res.writeHead(403)
    return res.end()
  }
  if (p.startsWith('/renew')) {
    res.writeHead(302, { Location: '/ok/renewed.bin' })
    return res.end()
  }
  if (p.startsWith('/single')) {
    res.writeHead(200, { 'Content-Length': body.length })
    return res.end(body)
  }
  if (p.startsWith('/disposition')) {
    const cd = Buffer.from(new URL(req.url, 'http://x').searchParams.get('v'), 'base64').toString()
    return sendRange(req, res, { headers: { 'Content-Disposition': cd } })
  }
  res.writeHead(404)
  res.end('missing')
}

const adapter = (ip) => ({
  id: `a_${ip}`, name: ip, description: ip, ip, kind: 'other', enabled: true, slot: 1,
  limitBps: 0, currentSpeedBps: 0, monthBytes: 0
})
const network = (...ips) => {
  const list = ips.map((ip) => adapter(ip))
  return { list, getActiveInterfaces: () => list.filter((i) => i.enabled), recordBytes: () => 0 }
}

let dirCounter = 0
let storeCounter = 0
const newStore = () => path.join(tmp, `store${storeCounter++}`)

async function start(net, urlPath, { filename = 'file.bin', supportsRange = true, dir, sourceUrl, store = newStore() } = {}) {
  const dest = dir || path.join(tmp, `dest${dirCounter++}`)
  const dm = new engine.DownloadManager(net, { storageDir: store })
  const id = await add(dm, urlPath, { filename, supportsRange, dest, sourceUrl })
  return { dm, id, task: () => dm.getTask(id), dest }
}

const add = (dm, urlPath, { filename = 'file.bin', supportsRange = true, dest, sourceUrl }) =>
  dm.createDownload({
    probe: { url: base + urlPath, totalBytes: body.length, supportsRange },
    sourceUrl: sourceUrl ?? base + urlPath,
    filename,
    destinationDir: dest
  })

const settingsStore = (dir = newStore()) =>
  new engine.SettingsStore(dir, {
    downloadDir: tmp, maxActiveDownloads: 3, notifyWhenDone: true, resumeOnStart: false, theme: 'system'
  })

async function settle(task, timeoutMs = 40000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const t = task()
    if (t.status === 'completed' || t.status === 'error') return t
    await sleep(50)
  }
  const t = task()
  throw new Error(`never finished: status=${t.status} ${t.downloadedBytes}/${t.totalBytes}`)
}

const assertIntact = (t) => {
  assert.equal(t.status, 'completed', t.errorMessage)
  assert.equal(sha(fs.readFileSync(t.destinationPath)), bodySha, 'file content differs from source')
  assert.equal(t.downloadedBytes, body.length)
}

before(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'netmerger-test-'))
  process.env.NETMERGER_TEST_USERDATA = path.join(tmp, 'userData')
  const outfile = path.join(tmp, 'engine.mjs')
  await build({
    stdin: {
      contents: `
        export { DownloadManager } from './src/main/download/downloadManager'
        export { probeUrl } from './src/main/download/probe'
        export { isMediaPlatformUrl } from './src/main/download/mediaExtractor'
        export { startApiServer } from './src/main/apiServer'
        export { SettingsStore } from './src/main/settings'
        export { NetworkManager } from './src/main/network/interfaces'
        export { buildMap } from './src/main/download/view'`,
      resolveDir: root,
      loader: 'ts'
    },
    bundle: true,
    platform: 'node',
    format: 'esm',
    outfile,
    logLevel: 'error',
    banner: { js: `import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);` },
    plugins: [{
      name: 'electron-stub',
      setup(b) {
        b.onResolve({ filter: /^electron$/ }, () => ({ path: 'electron', namespace: 'stub' }))
        b.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({
          contents: `export const app = { isPackaged: false, getPath: () => process.env.NETMERGER_TEST_USERDATA }`
        }))
      }
    }]
  })
  engine = await import(pathToFileURL(outfile))
  server = http.createServer(handler)
  await new Promise((r) => server.listen(0, '0.0.0.0', r))
  base = `http://127.0.0.1:${server.address().port}`
})

after(() => {
  server.closeAllConnections()
  server.close()
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5 })
  // The engine's speed ticker is an interval, so end the process once results are flushed.
  setTimeout(() => process.exit(), 200).unref()
})

test('download engine', { concurrency: true, timeout: 55000 }, async (t) => {
  const cases = {
    'combines two adapters into an intact file': async () => {
      const { task } = await start(network('127.0.0.1', '127.0.0.2'), '/ok/two.bin')
      assertIntact(await settle(task))
      const ips = new Set(hits.filter((h) => h.path === '/ok/two.bin').map((h) => h.ip))
      assert.deepEqual([...ips].sort(), ['127.0.0.1', '127.0.0.2'])
    },
    'does not corrupt the file when a server ignores Range': async () => {
      const { task } = await start(network('127.0.0.1', '127.0.0.2'), '/liar/a.bin')
      assertIntact(await settle(task))
    },
    'reports an error instead of retrying a 404 forever': async () => {
      const { task } = await start(network('127.0.0.1'), '/missing.bin')
      const done = await settle(task, 25000)
      assert.equal(done.status, 'error')
      assert.match(done.errorMessage, /404/)
    },
    'finishes when one adapter cannot connect': async () => {
      const { task } = await start(network('203.0.113.9', '127.0.0.1'), '/ok/dead.bin')
      assertIntact(await settle(task, 25000))
    },
    'finishes when one adapter connects but never responds': async () => {
      const { task } = await start(network('127.0.0.3', '127.0.0.1'), '/stall/a.bin')
      assertIntact(await settle(task, 45000))
    },
    'errors when every adapter is dead': async () => {
      const { task } = await start(network('203.0.113.9'), '/ok/alldead.bin')
      assert.equal((await settle(task, 45000)).status, 'error')
    },
    'retries truncated responses': async () => {
      const { task } = await start(network('127.0.0.1'), '/flaky/a.bin')
      assertIntact(await settle(task))
    },
    'pauses and resumes': async () => {
      const { dm, id, task } = await start(network('127.0.0.1'), '/slow/pause.bin')
      await sleep(700)
      await dm.pauseDownload(id)
      assert.equal(task().status, 'paused')
      await dm.resumeDownload(id)
      assertIntact(await settle(task))
    },
    'stops using an adapter that is switched off mid-download': async () => {
      const net = network('127.0.0.1', '127.0.0.2')
      const { task } = await start(net, '/slow/toggle.bin')
      await sleep(500)
      net.list[1].enabled = false
      await sleep(1500)
      const mark = hits.length
      assertIntact(await settle(task))
      const late = hits.slice(mark).filter((h) => h.path === '/slow/toggle.bin' && h.ip === '127.0.0.2')
      assert.equal(late.length, 0)
      assert.ok(!task().chunks.some((c) => c.assignedInterfaceId === 'a_127.0.0.2'))
    },
    'never falls back to an adapter the user switched off': async () => {
      const net = network('127.0.0.1')
      net.list[0].enabled = false
      const { task } = await start(net, '/ok/none.bin')
      assert.equal((await settle(task, 15000)).status, 'error')
      assert.equal(hits.filter((h) => h.path === '/ok/none.bin').length, 0)
    },
    'does not overwrite an existing file': async () => {
      const dir = path.join(tmp, 'existing')
      fs.mkdirSync(dir)
      fs.writeFileSync(path.join(dir, 'file.bin'), 'precious')
      const { task } = await start(network('127.0.0.1'), '/ok/dup.bin', { dir })
      assertIntact(await settle(task))
      assert.equal(fs.readFileSync(path.join(dir, 'file.bin'), 'utf8'), 'precious')
    },
    'keeps downloads inside the chosen folder': async () => {
      const { task, dest } = await start(network('127.0.0.1'), '/ok/trav.bin', { filename: '..\\..\\evil:name.bin' })
      const done = await settle(task)
      assertIntact(done)
      assert.equal(path.dirname(done.destinationPath), dest)
    },
    'renews an expired redirect target from the original link': async () => {
      const { task } = await start(network('127.0.0.1'), '/expired/a.bin', { sourceUrl: `${base}/renew/a.bin` })
      assertIntact(await settle(task))
    },
    'downloads single-stream servers': async () => {
      const { task } = await start(network('127.0.0.1', '127.0.0.2'), '/single/a.bin', { supportsRange: false })
      assertIntact(await settle(task))
    },
    'restores unfinished downloads after a restart': async () => {
      const store = newStore()
      const first = await start(network('127.0.0.1'), '/slow/restart.bin', { store })
      await sleep(600)
      await first.dm.pauseDownload(first.id)
      await sleep(500)
      const again = new engine.DownloadManager(network('127.0.0.1'), { storageDir: store })
      await again.restore?.()
      const restored = again.getTask(first.id)
      assert.ok(restored, 'download was forgotten')
      assert.equal(restored.status, 'paused')
      await again.resumeDownload(first.id)
      assertIntact(await settle(() => again.getTask(first.id)))
    },
    'runs only the allowed number of downloads and starts the next one': async () => {
      let max = 1
      const dm = new engine.DownloadManager(network('127.0.0.1'), { storageDir: newStore(), maxActive: () => max })
      const dest = path.join(tmp, 'queue')
      const ids = []
      for (const n of [1, 2, 3]) ids.push(await add(dm, `/slow/queue${n}.bin`, { dest, filename: `${n}.bin` }))
      const states = () => ids.map((id) => dm.getTask(id).status)
      assert.deepEqual(states(), ['downloading', 'queued', 'queued'])
      await dm.pauseDownload(ids[0])
      assert.deepEqual(states(), ['paused', 'downloading', 'queued'])
      await dm.pauseAll()
      assert.deepEqual(states(), ['paused', 'paused', 'paused'])
      max = 3
      await dm.resumeAll()
      assert.deepEqual(states(), ['downloading', 'downloading', 'downloading'])
      for (const id of ids) assertIntact(await settle(() => dm.getTask(id)))
      await dm.clearFinished()
      assert.equal(dm.getAllTasks().length, 0)
      assert.equal(fs.readdirSync(dest).length, 3, 'clearing the list must keep the files')
    },
    'continues interrupted downloads at startup when asked, but not paused ones': async () => {
      const store = newStore()
      fs.mkdirSync(store)
      const dm = new engine.DownloadManager(network('127.0.0.1'), { storageDir: newStore() })
      const task = (id, status) => ({
        id, status, url: `${base}/ok/${id}.bin`, sourceUrl: `${base}/ok/${id}.bin`, filename: `${id}.bin`,
        destinationPath: path.join(tmp, 'startup', `${id}.bin`), totalBytes: body.length, downloadedBytes: 0,
        supportsRange: true, speedBps: 0, etaSeconds: null, createdAt: 1,
        chunks: [{ index: 0, start: 0, end: body.length - 1, totalBytes: body.length, downloadedBytes: 0, status: 'pending' }]
      })
      fs.writeFileSync(path.join(store, 'downloads.json'), JSON.stringify([task('cut', 'downloading'), task('held', 'paused')]))
      const again = new engine.DownloadManager(network('127.0.0.1'), { storageDir: store })
      await again.restore(true)
      assertIntact(await settle(() => again.getTask('cut')))
      assert.equal(again.getTask('held').status, 'paused')
      assert.equal(dm.getAllTasks().length, 0)
    },
    'keeps to the speed limit of an adapter': async () => {
      const net = new engine.NetworkManager(settingsStore())
      const iface = { ...adapter('127.0.0.1'), limitBps: 5 * MB }
      net.interfaces = new Map([[iface.id, iface]])
      const began = Date.now()
      const { task } = await start(net, '/ok/limited.bin')
      const done = await settle(task)
      const seconds = (Date.now() - began) / 1000
      assertIntact(done)
      assert.ok(seconds > 3.2 && seconds < 8, `20 MB at 5 MB/s took ${seconds}s`)
      assert.equal(done.adapterBytes['127.0.0.1'], body.length)
    },
    'remembers settings, colours and data use': async () => {
      const dir = newStore()
      const first = settingsStore(dir)
      first.update({ maxActiveDownloads: 99, theme: 'dark', downloadDir: 'relative' })
      assert.equal(first.slotFor('Wi-Fi', ['Wi-Fi']), 1)
      assert.equal(first.slotFor('Phone', ['Wi-Fi', 'Phone']), 2)
      first.addUsage('Phone', 500)
      await first.save()
      const second = settingsStore(dir)
      assert.deepEqual(
        [second.get().maxActiveDownloads, second.get().theme, second.get().downloadDir], [10, 'dark', tmp]
      )
      assert.equal(second.slotFor('Phone', ['Phone']), 2, 'colour changed when another adapter left')
      assert.equal(second.monthUsage('Phone'), 500)
    },
    'chunk map shows partial chunks and who delivered them': async () => {
      const chunk = (index, downloadedBytes, adapter) => ({
        index, start: index * 800, end: index * 800 + 799, totalBytes: 800, downloadedBytes, status: 'pending', adapter
      })
      const map = engine.buildMap([chunk(0, 800, 'A'), chunk(1, 405, 'B')], 1600)
      assert.equal(map.length, 160)
      assert.deepEqual([map[0].fill, map[0].adapter], [1, 'A'])
      assert.deepEqual([map[80].fill, map[80].adapter], [1, 'B'])
      assert.equal(map[120].fill, 0.5)
      assert.equal(map[121].fill, 0)
      assert.equal(map[121].adapter, undefined)
    },
    'probe reads size and range support': async () => {
      const r = await engine.probeUrl(`${base}/ok/my%20file.zip`)
      assert.equal(r.totalBytes, body.length)
      assert.equal(r.supportsRange, true)
      assert.equal(r.filename, 'my file.zip')
    },
    'probe rejects a 404': async () => {
      await assert.rejects(engine.probeUrl(`${base}/missing.bin`), /404/)
    },
    'probe parses Content-Disposition safely': async () => {
      const name = async (v) =>
        (await engine.probeUrl(`${base}/disposition/x.bin?v=${encodeURIComponent(Buffer.from(v).toString('base64'))}`)).filename
      assert.equal(await name('attachment; filename="100% done.zip"'), '100% done.zip')
      assert.equal(await name(`attachment; filename="a.zip"; filename*=UTF-8''na%C3%AFve.zip`), 'naïve.zip')
      assert.equal(await name('attachment; filename="..\\..\\evil.exe"'), 'evil.exe')
    },
    'only real media hosts go to yt-dlp': async () => {
      for (const u of ['https://www.dropbox.com/s/a/b.zip', 'https://linux.com/a.iso', 'https://a.com/?ref=youtube.com'])
        assert.equal(engine.isMediaPlatformUrl(u), false, u)
      for (const u of ['https://x.com/a/status/1', 'https://m.youtube.com/watch?v=1', 'https://youtu.be/1'])
        assert.equal(engine.isMediaPlatformUrl(u), true, u)
    },
    'local API refuses other websites': async () => {
      const api = engine.startApiServer({ getDownloads: async () => [] }, 0)
      await new Promise((r) => (api.listening ? r() : api.once('listening', r)))
      try {
        assert.equal(api.address().address, '127.0.0.1')
        const u = `http://127.0.0.1:${api.address().port}/api/getDownloads`
        const post = (Origin) => fetch(u, { method: 'POST', body: '[]', headers: { Origin } })
        assert.equal((await post('https://evil.example')).status, 403)
        assert.equal((await post('http://localhost:5173')).status, 200)
      } finally {
        api.close()
      }
    }
  }
  await Promise.all(Object.entries(cases).map(([name, fn]) => t.test(name, { timeout: 50000 }, fn)))
})
