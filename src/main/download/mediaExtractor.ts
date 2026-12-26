import { spawn, spawnSync, execFile } from 'node:child_process'
import { createRequire } from 'node:module'
import path from 'node:path'
import fs from 'node:fs'
import { promisify } from 'node:util'
import { app } from 'electron'
import type { MediaQuality, ProbeResult } from '../../shared/types'
import { sanitizeFilename } from './filenames'

/**
 * An updated copy of yt-dlp. The app version is part of the name, so a new app release goes back
 * to the engine it ships with instead of an old download.
 */
const updatedYtDlpPath = () => path.join(app.getPath('userData'), 'bin', `yt-dlp-${app.getVersion()}.exe`)

function bundledYtDlpPath(): string {
  if (app.isPackaged) return path.join(process.resourcesPath, 'bin', 'yt-dlp.exe')
  const candidates = [
    path.resolve('bin', 'yt-dlp.exe'),
    path.join(import.meta.dirname, '..', '..', 'bin', 'yt-dlp.exe')
  ]
  return candidates.find((c) => fs.existsSync(c)) || candidates[0]
}

export function getYtDlpPath(): string {
  const updated = updatedYtDlpPath()
  return fs.existsSync(updated) ? updated : bundledYtDlpPath()
}

export async function getYtDlpVersion(): Promise<string> {
  const { stdout } = await execFileAsync(getYtDlpPath(), ['--version'], { windowsHide: true, timeout: 20000 })
  return stdout.trim()
}

/** Video sites change often, and only a current yt-dlp keeps up. Returns the version now in use. */
export async function updateYtDlp(): Promise<string> {
  const target = updatedYtDlpPath()
  const working = target.replace(/\.exe$/, '.new.exe')
  await fs.promises.mkdir(path.dirname(target), { recursive: true })
  // The installed file may be read-only and in use, so a copy updates itself (and checks its hash)
  await fs.promises.copyFile(getYtDlpPath(), working)
  try {
    await execFileAsync(working, ['--update-to', 'stable'], { windowsHide: true, timeout: 180000 })
    // It must run before it may replace the engine that works today
    await execFileAsync(working, ['--version'], { windowsHide: true, timeout: 20000 })
    await fs.promises.rename(working, target)
  } catch (err: any) {
    await fs.promises.rm(working, { force: true }).catch(() => {})
    throw new Error(describeError(err.stderr || '', 'The video engine could not be updated'))
  }
  return getYtDlpVersion()
}

// Path to bundled ffmpeg binary
export function getFfmpegPath(): string {
  if (app.isPackaged) return path.join(process.resourcesPath, 'bin', 'ffmpeg.exe')
  try {
    const ffmpeg = createRequire(import.meta.url)('ffmpeg-static')
    if (ffmpeg && fs.existsSync(ffmpeg)) return ffmpeg
  } catch {}
  return ''
}

const execFileAsync = promisify(execFile)

const MEDIA_HOSTS = [
  'youtube.com',
  'youtu.be',
  'tiktok.com',
  'instagram.com',
  'twitter.com',
  'x.com',
  'reddit.com',
  'facebook.com',
  'fb.watch',
  'soundcloud.com',
  'vimeo.com',
  'twitch.tv'
]

export function isMediaPlatformUrl(url: string): boolean {
  let host: string
  try {
    host = new URL(url).hostname.toLowerCase()
  } catch {
    return false
  }
  return MEDIA_HOSTS.some((h) => host === h || host.endsWith(`.${h}`))
}

// YouTube needs a JavaScript runtime. Electron can act as Node, so users don't have to install it.
const COMMON_ARGS = [
  '--no-update',
  '--no-playlist',
  '--encoding',
  'utf-8',
  '--js-runtimes',
  `node:${process.execPath}`
]
// Highest resolution first. At equal quality prefer H.264 + AAC, which every Windows player opens.
const sortFor = (resolution: string) => ['-S', `${resolution},fps,vcodec:h264,acodec:aac`]
const QUALITY_ARGS: Record<MediaQuality, string[]> = {
  best: sortFor('res'),
  '1080': sortFor('res:1080'),
  '720': sortFor('res:720'),
  audio: ['-f', 'ba/b', '-x', '--audio-format', 'mp3', '--audio-quality', '0']
}

const childEnv = () => ({ ...process.env, ELECTRON_RUN_AS_NODE: '1' })

/** Picks the useful part of yt-dlp's stderr. */
function describeError(stderr: string, fallback: string): string {
  const line = stderr.split(/\r?\n/).find((l) => l.startsWith('ERROR:'))
  return line ? line.replace(/^ERROR:\s*/, '') : stderr.trim() || fallback
}

export function extractMediaInfo(url: string): Promise<ProbeResult> {
  return new Promise((resolve, reject) => {
    execFile(
      getYtDlpPath(),
      [...COMMON_ARGS, ...QUALITY_ARGS.best, '--dump-json', '--', url],
      { maxBuffer: 64 * 1024 * 1024, timeout: 45000, windowsHide: true, env: childEnv() },
      (err, stdout, stderr) => {
        if (err) {
          const reason = err.killed ? 'The site took too long to respond' : err.message
          return reject(new Error(describeError(stderr, reason)))
        }
        try {
          // Posts with several videos print one JSON document per line
          const data = JSON.parse(stdout.split(/\r?\n/, 1)[0])
          // Separate video and audio streams are merged into MP4; single streams keep their format
          const ext = data.requested_formats ? 'mp4' : data.ext || 'mp4'
          resolve({
            url,
            filename: sanitizeFilename(`${String(data.title || 'Video').replace(/[\\/]/g, '_').slice(0, 150)}.${ext}`),
            totalBytes: data.filesize || data.filesize_approx || 0,
            supportsRange: true,
            etag: null,
            lastModified: null,
            contentType: data.vcodec === 'none' ? `audio/${ext}` : `video/${ext}`,
            isWebPage: false,
            isMediaPlatform: true,
            thumbnail: data.thumbnail || undefined
          })
        } catch {
          reject(new Error('Failed to parse media metadata'))
        }
      }
    )
  })
}

export interface MediaDownloadProgress {
  downloadedBytes: number
  totalBytes: number
  speedBps: number
  etaSeconds: number | null
}

const PROGRESS_PREFIX = 'netmerger-progress:'
const PATH_PREFIX = 'netmerger-path:'

/** Downloads with yt-dlp and resolves to the path of the finished file. */
export function downloadMedia(
  url: string,
  destinationPath: string,
  onProgress: (prog: MediaDownloadProgress) => void,
  signal: AbortSignal,
  options: { quality?: MediaQuality; sourceAddress?: string; limitBps?: number } = {}
): Promise<string> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(new Error('Aborted'))

    const ffmpeg = getFfmpegPath()
    const withoutExt = destinationPath.replace(/\.[A-Za-z0-9]{2,5}$/, '')
    const args = [
      ...COMMON_ARGS,
      ...(ffmpeg ? ['--ffmpeg-location', ffmpeg] : []),
      ...QUALITY_ARGS[options.quality ?? 'best'],
      ...(options.sourceAddress ? ['--source-address', options.sourceAddress] : []),
      ...(options.limitBps ? ['--limit-rate', String(options.limitBps)] : []),
      '--playlist-items',
      '1',
      '--merge-output-format',
      'mp4',
      '--newline',
      '--progress',
      '--no-simulate',
      '--progress-template',
      `download:${PROGRESS_PREFIX}%(progress.filename)j|%(progress.downloaded_bytes)s|%(progress.total_bytes,progress.total_bytes_estimate)s|%(progress.speed)s|%(progress.eta)s`,
      '--print',
      `after_move:${PATH_PREFIX}%(filepath)s`,
      // A literal % in the title must not be read as a template field
      '-o',
      `${withoutExt.replace(/%/g, '%%')}.%(ext)s`,
      '--',
      url
    ]

    const proc = spawn(getYtDlpPath(), args, { windowsHide: true, env: childEnv() })
    let errorOutput = ''
    let finalPath = destinationPath
    let buffered = ''
    // Video and audio arrive as separate files; add them up so progress never jumps back
    const files = new Map<string, { done: number; total: number }>()

    const onAbort = () => {
      if (!proc.pid) return
      if (process.platform === 'win32') {
        spawnSync('taskkill', ['/pid', String(proc.pid), '/T', '/F'], { windowsHide: true })
      } else {
        proc.kill('SIGKILL')
      }
    }
    signal.addEventListener('abort', onAbort)

    const handleLine = (line: string) => {
      if (line.startsWith(PATH_PREFIX)) {
        finalPath = line.slice(PATH_PREFIX.length)
      } else if (line.startsWith(PROGRESS_PREFIX)) {
        const fields = line.slice(PROGRESS_PREFIX.length).split('|')
        const [done, total, speed, eta] = fields.slice(-4).map((v) => Number(v) || 0)
        files.set(fields.slice(0, -4).join('|'), { done, total })
        let downloadedBytes = 0
        let totalBytes = 0
        for (const f of files.values()) {
          downloadedBytes += f.done
          totalBytes += Math.max(f.total, f.done)
        }
        onProgress({
          downloadedBytes: Math.round(downloadedBytes),
          totalBytes: Math.round(totalBytes),
          speedBps: Math.round(speed),
          etaSeconds: eta > 0 ? Math.round(eta) : null
        })
      }
    }

    proc.stdout.setEncoding('utf8')
    proc.stdout.on('data', (text: string) => {
      const lines = (buffered + text).split(/\r?\n/)
      buffered = lines.pop() || ''
      lines.forEach(handleLine)
    })
    proc.stderr.setEncoding('utf8')
    proc.stderr.on('data', (text: string) => {
      errorOutput += text
    })

    proc.on('close', (code) => {
      signal.removeEventListener('abort', onAbort)
      if (signal.aborted) return reject(new Error('Aborted'))
      if (buffered) handleLine(buffered)
      if (code === 0) resolve(finalPath)
      else reject(new Error(describeError(errorOutput, `yt-dlp exited with code ${code}`)))
    })
    proc.on('error', (err) => {
      signal.removeEventListener('abort', onAbort)
      reject(err)
    })
  })
}
