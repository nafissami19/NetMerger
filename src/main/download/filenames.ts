import { existsSync } from 'node:fs'
import path from 'node:path'

/** Reduces any server- or user-supplied name to one that is a single, valid Windows filename. */
export function sanitizeFilename(name: string, fallback = 'download.bin'): string {
  const base = name.split(/[\\/]/).pop() || ''
  let clean = base
    // eslint-disable-next-line no-control-regex
    .replace(/[<>:"|?*\u0000-\u001f]/g, '_')
    .replace(/[. ]+$/, '')
    .trim()
  if (/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(clean)) clean = `_${clean}`
  if (!clean) return fallback
  if (clean.length > 180) {
    const ext = path.extname(clean).slice(0, 20)
    clean = clean.slice(0, 180 - ext.length) + ext
  }
  return clean
}

/** Returns `dir/name.ext`, or `dir/name (1).ext` and so on when that is already taken. */
export function uniquePath(dir: string, filename: string, isReserved: (p: string) => boolean): string {
  const { name, ext } = path.parse(filename)
  let candidate = path.join(dir, filename)
  for (let n = 1; existsSync(candidate) || isReserved(candidate); n++) {
    candidate = path.join(dir, `${name} (${n})${ext}`)
  }
  return candidate
}

function tryDecode(value: string): string {
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

export function filenameFromHeaders(contentDisposition: string, urlPath: string): string {
  // RFC 5987 form (filename*=UTF-8''...) takes priority and is always percent-encoded
  const extended = /filename\*\s*=\s*(?:utf-8|iso-8859-1)?'[^']*'([^;]+)/i.exec(contentDisposition)
  if (extended) return sanitizeFilename(tryDecode(extended[1].trim()))

  const plain = /filename\s*=\s*(?:"([^"]*)"|([^;]+))/i.exec(contentDisposition)
  const plainName = (plain?.[1] ?? plain?.[2] ?? '').trim()
  if (plainName) return sanitizeFilename(tryDecode(plainName))

  return sanitizeFilename(tryDecode(urlPath.split('/').pop() || ''))
}
