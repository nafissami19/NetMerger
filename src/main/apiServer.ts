import { createServer } from 'node:http'
import { API_METHODS, type AppApi } from '../shared/types'

const LOCAL_ORIGIN = /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/
const LOCAL_HOST = /^(localhost|127\.0\.0\.1)(:\d+)?$/

/**
 * Development-only bridge that lets the UI run in a normal browser (`npm run dev:web`).
 * It can write files, so it must never answer other websites or other computers.
 */
export function startApiServer(api: AppApi, port = 5174) {
  const server = createServer(async (req, res) => {
    const { origin, host } = req.headers
    if ((origin && !LOCAL_ORIGIN.test(origin)) || !LOCAL_HOST.test(host || '')) {
      res.writeHead(403).end()
      return
    }
    if (origin) res.setHeader('Access-Control-Allow-Origin', origin)
    res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS')
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type')
    if (req.method === 'OPTIONS') {
      res.writeHead(204).end()
      return
    }

    const reply = (status: number, value: unknown) => {
      res.writeHead(status, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify(value ?? null))
    }
    const method = API_METHODS.find((m) => req.url === `/api/${m}`)
    if (req.method !== 'POST' || !method) return reply(404, { error: 'Not found' })

    try {
      let body = ''
      for await (const chunk of req) body += chunk
      const args = JSON.parse(body || '[]')
      reply(200, await (api[method] as (...a: unknown[]) => Promise<unknown>)(...args))
    } catch (err: any) {
      reply(500, { error: err.message })
    }
  })

  server.on('error', (err: NodeJS.ErrnoException) => {
    console.warn(
      err.code === 'EADDRINUSE'
        ? `[API Server] Port ${port} is already in use; browser mode is unavailable.`
        : `[API Server] ${err.message}`
    )
  })
  server.listen(port, '127.0.0.1')
  return server
}
