import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron'
import { API_METHODS, type AppApi, type WindowApi } from '../shared/types'

const calls = Object.fromEntries(
  API_METHODS.map((method) => [
    method,
    (...args: unknown[]) => ipcRenderer.invoke(`api:${method}`, ...args)
  ])
) as unknown as AppApi

function subscribe<T>(channel: string) {
  return (callback: (value: T) => void) => {
    const handler = (_event: IpcRendererEvent, value: T) => callback(value)
    ipcRenderer.on(channel, handler)
    return () => {
      ipcRenderer.removeListener(channel, handler)
    }
  }
}

const api: WindowApi = {
  ...calls,
  onDownloads: subscribe('downloads'),
  onInterfaces: subscribe('interfaces')
}

contextBridge.exposeInMainWorld('api', api)
