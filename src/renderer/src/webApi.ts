import {
  API_METHODS,
  type AppApi,
  type DownloadView,
  type NetworkInterfaceInfo,
  type WindowApi
} from '../../shared/types'

const API_BASE = 'http://localhost:5174/api'

async function call(method: string, args: unknown[]) {
  const res = await fetch(`${API_BASE}/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(args)
  })
  const data = await res.json()
  if (!res.ok) throw new Error(data.error)
  return data
}

function poll<T>(load: () => Promise<T>) {
  return (callback: (value: T) => void) => {
    const timer = setInterval(() => load().then(callback, () => {}), 1000)
    return () => clearInterval(timer)
  }
}

/** Talks to a running `npm run dev` app when the UI is opened in a normal browser. */
export function createBrowserWebApi(): WindowApi {
  const calls = Object.fromEntries(
    API_METHODS.map((method) => [method, (...args: unknown[]) => call(method, args)])
  ) as unknown as AppApi
  return {
    ...calls,
    onDownloads: poll<DownloadView[]>(calls.getDownloads),
    onInterfaces: poll<NetworkInterfaceInfo[]>(calls.getInterfaces)
  }
}
