import { createWriteStream } from 'node:fs'
import { request as httpRequest, type ClientRequest, type IncomingMessage } from 'node:http'
import { request as httpsRequest } from 'node:https'

export interface DownloadChunkOptions {
  url: string
  /** First and last byte to request. Omit for servers that cannot serve ranges. */
  range?: { start: number; end: number; fileSize: number }
  localAddress: string
  partFilePath: string
  /** Append to the part file instead of replacing it. */
  append: boolean
  signal: AbortSignal
  /** May return a number of ms to stop reading for, to keep to a speed limit */
  onProgress: (bytesRead: number) => number | void
}

export class HttpStatusError extends Error {
  constructor(public readonly status: number) {
    super(`Server responded with HTTP ${status}`)
  }
}

/** The server sent the whole file (200) in answer to a request for part of it. */
export class RangeIgnoredError extends Error {
  constructor() {
    super('Server ignored the range request')
  }
}

/** Retrying cannot help: the disk is failing or the remote file is a different one now. */
export class FatalDownloadError extends Error {}

const STALL_TIMEOUT_MS = 15000 // 15 seconds without data = stall
const MAX_REDIRECTS = 5

export const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36 NetMerger/1.0'

/**
 * Downloads one slice into a part file. Settles only after the part file is closed,
 * so callers can immediately stat, reopen or delete it.
 */
export function downloadChunkToFile(options: DownloadChunkOptions): Promise<void> {
  const { url, range, localAddress, partFilePath, append, signal, onProgress } = options

  return new Promise<void>((resolve, reject) => {
    if (signal.aborted) return reject(new Error('Aborted'))

    let clientReq: ClientRequest | null = null
    let currentRes: IncomingMessage | null = null
    let stallTimer: NodeJS.Timeout | undefined
    let settled = false
    let received = 0

    const writeStream = createWriteStream(partFilePath, { flags: append ? 'a' : 'w' })

    const finish = (error?: Error) => {
      if (settled) return
      settled = true
      clearTimeout(stallTimer)
      signal.removeEventListener('abort', onAbort)
      const done = () => (error ? reject(error) : resolve())
      if (error) {
        currentRes?.destroy()
        clientReq?.destroy()
      }
      if (writeStream.closed) return done()
      writeStream.once('close', done)
      writeStream.destroy()
    }

    const onAbort = () => finish(new Error('Aborted'))

    const resetStallWatchdog = () => {
      clearTimeout(stallTimer)
      stallTimer = setTimeout(
        () => finish(new Error(`Connection stalled (no data for ${STALL_TIMEOUT_MS / 1000}s)`)),
        STALL_TIMEOUT_MS
      )
    }

    signal.addEventListener('abort', onAbort)
    resetStallWatchdog()

    writeStream.on('error', (err) =>
      finish(new FatalDownloadError(`Could not write to disk: ${err.message}`))
    )
    writeStream.on('finish', () => {
      const expected = range ? range.end - range.start + 1 : received
      finish(
        received === expected
          ? undefined
          : new Error(`Incomplete response: got ${received} of ${expected} bytes`)
      )
    })

    const executeRequest = (targetUrl: string, redirectCount: number) => {
      const headers: Record<string, string> = {
        'User-Agent': USER_AGENT,
        Accept: '*/*',
        'Accept-Encoding': 'identity'
      }
      if (range) headers.Range = `bytes=${range.start}-${range.end}`

      const reqFn = targetUrl.startsWith('https:') ? httpsRequest : httpRequest
      const req = reqFn(
        targetUrl,
        {
          method: 'GET',
          headers,
          // Core magic: Binds this TCP socket directly to the physical interface IP!
          localAddress: localAddress || undefined,
          // An IPv4-bound socket cannot connect to an IPv6 address, so never resolve to one.
          family: localAddress ? 4 : undefined
        },
        (res) => {
          if (settled) return void res.destroy()
          const status = res.statusCode || 0

          if (status >= 300 && status < 400 && res.headers.location) {
            res.resume()
            if (redirectCount >= MAX_REDIRECTS) return finish(new Error('Too many redirects'))
            try {
              return executeRequest(new URL(res.headers.location, targetUrl).href, redirectCount + 1)
            } catch (err) {
              return finish(err as Error)
            }
          }

          currentRes = res
          res.on('error', finish)

          if (status !== 200 && status !== 206) return finish(new HttpStatusError(status))

          if (range) {
            const wholeFile = range.start === 0 && range.end === range.fileSize - 1
            if (status === 200) {
              if (!wholeFile) return finish(new RangeIgnoredError())
            } else {
              const match = /bytes (\d+)-\d+\/(\d+|\*)/.exec(res.headers['content-range'] || '')
              if (match && match[2] !== '*' && Number(match[2]) !== range.fileSize) {
                return finish(
                  new FatalDownloadError('The file changed on the server. Remove it and add it again.')
                )
              }
              if (match && Number(match[1]) !== range.start) return finish(new RangeIgnoredError())
            }
          }

          res.on('data', (chunk: Buffer) => {
            if (settled) return
            resetStallWatchdog()
            received += chunk.length
            const delay = onProgress(chunk.length) || 0
            if (!writeStream.write(chunk)) {
              hold()
              writeStream.once('drain', release)
            }
            if (delay > 0) {
              hold()
              setTimeout(release, delay)
            }
          })
          res.on('end', () => writeStream.end())

          // Reading continues once the disk has caught up and the speed limit allows it
          let holds = 0
          const hold = () => {
            if (holds++ === 0) res.pause()
          }
          const release = () => {
            if (--holds > 0 || settled) return
            resetStallWatchdog()
            res.resume()
          }
        }
      )
      clientReq = req
      req.on('error', finish)
      req.end()
    }

    try {
      executeRequest(url, 0)
    } catch (err) {
      finish(err as Error)
    }
  })
}
