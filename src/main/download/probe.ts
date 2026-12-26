import { request as httpRequest, type IncomingHttpHeaders } from 'node:http'
import { request as httpsRequest } from 'node:https'
import type { ProbeResult } from '../../shared/types'
import { USER_AGENT } from './chunkDownloader'
import { filenameFromHeaders } from './filenames'
import { isMediaPlatformUrl, extractMediaInfo } from './mediaExtractor'

const MAX_REDIRECTS = 5
const PROBE_TIMEOUT_MS = 10000

interface ProbeResponse {
  statusCode: number
  headers: IncomingHttpHeaders
}

function doRequest(
  url: string,
  headers: Record<string, string>,
  method = 'GET'
): Promise<ProbeResponse> {
  return new Promise((resolve, reject) => {
    const reqFn = url.startsWith('https:') ? httpsRequest : httpRequest
    const req = reqFn(
      url,
      {
        method,
        headers: {
          'User-Agent': USER_AGENT,
          Accept: '*/*',
          'Accept-Encoding': 'identity',
          Connection: 'close',
          ...headers
        },
        timeout: PROBE_TIMEOUT_MS
      },
      (res) => {
        resolve({ statusCode: res.statusCode || 0, headers: res.headers })
        // Only the headers matter; reading on would download the whole file
        res.on('error', () => {})
        res.destroy()
      }
    )
    req.on('error', reject)
    req.on('timeout', () => req.destroy(new Error('The server did not respond in time')))
    req.end()
  })
}

/** Asks for one byte; servers that refuse that get a HEAD, then a plain GET. */
async function requestHeaders(url: string): Promise<ProbeResponse> {
  const attempts = [
    () => doRequest(url, { Range: 'bytes=0-0' }),
    () => doRequest(url, {}, 'HEAD'),
    () => doRequest(url, {})
  ]
  let failure: Error = new Error('Could not reach the server')
  for (const attempt of attempts) {
    try {
      const res = await attempt()
      if (res.statusCode < 400) return res
      failure = new Error(`Server responded with HTTP ${res.statusCode}`)
    } catch (err) {
      failure = err as Error
    }
  }
  throw failure
}

function parseHttpUrl(value: string): URL {
  let parsed: URL
  try {
    parsed = new URL(value)
  } catch {
    throw new Error('That is not a valid link')
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Only http and https links are supported')
  }
  return parsed
}

export async function probeUrl(targetUrl: string): Promise<ProbeResult> {
  parseHttpUrl(targetUrl)
  if (!isMediaPlatformUrl(targetUrl)) return probeDirect(targetUrl)

  try {
    return await extractMediaInfo(targetUrl)
  } catch (mediaErr) {
    // Media sites also host plain files, but saving their HTML page is never what was wanted
    const direct = await probeDirect(targetUrl).catch(() => null)
    if (direct && !direct.isWebPage) return direct
    throw mediaErr
  }
}

async function probeDirect(targetUrl: string): Promise<ProbeResult> {
  let currentUrl = targetUrl

  for (let redirects = 0; redirects <= MAX_REDIRECTS; redirects++) {
    const parsed = parseHttpUrl(currentUrl)
    const { statusCode, headers } = await requestHeaders(currentUrl)

    if (statusCode >= 300 && statusCode < 400 && headers.location) {
      currentUrl = new URL(headers.location, currentUrl).href
      continue
    }

    // Only a real 206 proves range support; an Accept-Ranges header alone is often wrong
    const supportsRange = statusCode === 206
    const rangeTotal = /\/(\d+)$/.exec(headers['content-range'] || '')
    const totalBytes = supportsRange
      ? Number(rangeTotal?.[1] || 0)
      : parseInt(headers['content-length'] || '', 10) || 0

    let filename = filenameFromHeaders(headers['content-disposition'] || '', parsed.pathname)
    const contentType = headers['content-type'] || null
    const isWebPage =
      (contentType || '').toLowerCase().includes('text/html') && !headers['content-disposition']
    if (isWebPage && !filename.includes('.')) filename += '.html'

    return {
      url: currentUrl,
      filename,
      totalBytes,
      supportsRange,
      etag: headers.etag || null,
      lastModified: headers['last-modified'] || null,
      contentType,
      isWebPage,
      webPageMessage: isWebPage
        ? 'This link opens a web page, not a file. Downloading it saves only the page itself.'
        : undefined
    }
  }

  throw new Error(`Too many redirects (more than ${MAX_REDIRECTS})`)
}
