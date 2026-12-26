import { execFile } from 'node:child_process'
import { networkInterfaces } from 'node:os'
import { promisify } from 'node:util'
import type { NetworkInterfaceInfo, NetworkInterfaceKind } from '../../shared/types'
import type { SettingsStore } from '../settings'

const execFileAsync = promisify(execFile)

interface WindowsAdapter {
  Name: string
  InterfaceDescription: string
  /** Lowest metric of its internet routes, null when it has none */
  RouteMetric: number | null
}

export class NetworkManager {
  private interfaces: Map<string, NetworkInterfaceInfo> = new Map()
  private routeMetrics: Map<string, number> = new Map()
  /** Bytes received in the current one-second window, by interface id */
  private windowBytes: Map<string, number> = new Map()
  /** When the bytes already received would have arrived at the limited speed, by adapter name */
  private paidUntil: Map<string, number> = new Map()
  private speedTimer: NodeJS.Timeout | null = null
  private ticks = 0
  private cachedWindowsAdapters: WindowsAdapter[] = []
  private lastAdaptersQueryTime = 0
  private adaptersQuery: Promise<void> | null = null
  private static readonly ADAPTER_CACHE_TTL_MS = 30000
  private static readonly ADAPTER_RETRY_MS = 5000

  constructor(private readonly settings: SettingsStore) {
    this.startSpeedTracker()
  }

  /** Counts received bytes. Returns how many ms to pause reading to respect the speed limit. */
  public recordBytes(interfaceId: string, bytes: number): number {
    this.windowBytes.set(interfaceId, (this.windowBytes.get(interfaceId) ?? 0) + bytes)
    const iface = this.interfaces.get(interfaceId)
    if (!iface) return 0
    this.settings.addUsage(iface.name, bytes)

    if (!iface.limitBps) return 0
    const now = Date.now()
    const until = Math.max(now, this.paidUntil.get(iface.name) ?? 0) + (bytes / iface.limitBps) * 1000
    this.paidUntil.set(iface.name, until)
    return until - now
  }

  private startSpeedTracker() {
    this.speedTimer = setInterval(() => {
      for (const [id, iface] of this.interfaces) {
        iface.currentSpeedBps = this.windowBytes.get(id) ?? 0
      }
      this.windowBytes.clear()
      // Monthly usage changes constantly while downloading; a write every 10 s is plenty
      if (++this.ticks % 10 === 0) void this.settings.save()
    }, 1000)
    this.speedTimer.unref()
  }

  public async refreshInterfaces(): Promise<NetworkInterfaceInfo[]> {
    const windowsAdapters = await this.queryWindowsAdapters()
    const found: { name: string; address: string }[] = []
    for (const [name, infos] of Object.entries(networkInterfaces())) {
      for (const info of infos ?? []) {
        // Skip internal/loopback and non-IPv4 addresses for standard direct socket binding
        if (!info.internal && info.family === 'IPv4') found.push({ name, address: info.address })
      }
    }
    const present = found.map((f) => f.name)

    const results = found.map(({ name, address }): NetworkInterfaceInfo => {
      const id = `${name}_${address}`
      const adapter = windowsAdapters.find((a) => a.Name.toLowerCase() === name.toLowerCase())
      const description = adapter?.InterfaceDescription || name
      const prefs = this.settings.adapter(name)
      const hasInternetRoute = adapter ? adapter.RouteMetric !== null : undefined
      // Adapters without an internet route (VPN meshes, virtual switches) start switched off
      const enabled = prefs.enabled ?? hasInternetRoute !== false
      this.routeMetrics.set(id, adapter?.RouteMetric ?? Number.MAX_SAFE_INTEGER)

      return {
        id,
        name,
        description,
        ip: address,
        kind: this.classifyKind(name, description),
        hasInternetRoute,
        enabled,
        // Until Windows has described an adapter, it may still turn out to be unusable
        slot: prefs.slot ?? (enabled && adapter ? this.settings.slotFor(name, present) : 0),
        limitBps: prefs.limitBps ?? 0,
        currentSpeedBps: this.interfaces.get(id)?.currentSpeedBps ?? 0,
        monthBytes: this.settings.monthUsage(name)
      }
    })

    // Also forgets adapters that were unplugged or got a new address
    this.interfaces = new Map(results.map((i) => [i.id, i]))
    return results
  }

  /** Enabled adapters, the one Windows itself prefers first. */
  public getActiveInterfaces(): NetworkInterfaceInfo[] {
    const metric = (i: NetworkInterfaceInfo) => this.routeMetrics.get(i.id) ?? Number.MAX_SAFE_INTEGER
    return Array.from(this.interfaces.values())
      .filter((i) => i.enabled)
      .sort((a, b) => metric(a) - metric(b))
  }

  public setEnabled(id: string, enabled: boolean): void {
    const iface = this.interfaces.get(id)
    if (!iface) return
    iface.enabled = enabled
    this.settings.updateAdapter(iface.name, { enabled })
  }

  public setLimit(id: string, limitBps: number): void {
    const iface = this.interfaces.get(id)
    if (!iface || !Number.isFinite(limitBps)) return
    // Below ~50 KB/s servers start dropping the connection as idle
    iface.limitBps = limitBps > 0 ? Math.max(50 * 1024, Math.round(limitBps)) : 0
    this.paidUntil.delete(iface.name)
    this.settings.updateAdapter(iface.name, { limitBps: iface.limitBps })
  }

  private classifyKind(name: string, description: string): NetworkInterfaceKind {
    const combined = `${name} ${description}`.toLowerCase()
    if (/wi-?fi|wireless|802\.11|wlan/.test(combined)) return 'wifi'
    if (/rndis|remote ndis|usb|tether|apple mobile/.test(combined)) return 'usb'
    if (/\btap\b|tap-|\btun\b|tunnel|vpn|wireguard|tailscale|zerotier/.test(combined)) return 'vpn'
    if (/ethernet|gigabit|\blan\b|realtek/.test(combined)) return 'ethernet'
    return 'other'
  }

  private async queryWindowsAdapters(): Promise<WindowsAdapter[]> {
    if (process.platform !== 'win32') return []
    const age = Date.now() - this.lastAdaptersQueryTime
    const known = new Set(this.cachedWindowsAdapters.map((a) => a.Name.toLowerCase()))
    const hasNewAdapter = Object.entries(networkInterfaces()).some(
      ([name, infos]) =>
        infos?.some((i) => !i.internal && i.family === 'IPv4') && !known.has(name.toLowerCase())
    )

    if (hasNewAdapter && age >= NetworkManager.ADAPTER_RETRY_MS) {
      // Something was just plugged in: wait for its details
      await this.runAdaptersQuery()
    } else if (this.adaptersQuery && known.size === 0) {
      await this.adaptersQuery
    } else if (age >= NetworkManager.ADAPTER_CACHE_TTL_MS) {
      // Merely stale: refresh in the background without holding up the dashboard
      void this.runAdaptersQuery()
    }
    return this.cachedWindowsAdapters
  }

  private runAdaptersQuery(): Promise<void> {
    this.adaptersQuery ??= (async () => {
      this.lastAdaptersQueryTime = Date.now()
      try {
        // 0.0.0.0/1 is how full-tunnel VPNs express a default route
        const psCommand = `[Console]::OutputEncoding = [Text.Encoding]::UTF8
$routes = @(Get-NetRoute -AddressFamily IPv4 -ErrorAction SilentlyContinue | Where-Object { $_.DestinationPrefix -in '0.0.0.0/0', '0.0.0.0/1' })
ConvertTo-Json -Compress -InputObject @(Get-NetAdapter -IncludeHidden | Where-Object { $_.Status -eq 'Up' } | ForEach-Object {
  $index = $_.ifIndex
  $metric = ($routes | Where-Object { $_.ifIndex -eq $index } | ForEach-Object { [int]$_.RouteMetric + [int]$_.InterfaceMetric } | Measure-Object -Minimum).Minimum
  @{ Name = $_.Name; InterfaceDescription = $_.InterfaceDescription; RouteMetric = $metric }
})`
        const { stdout } = await execFileAsync('powershell', ['-NoProfile', '-Command', psCommand], {
          timeout: 15000,
          windowsHide: true
        })
        const parsed = JSON.parse(stdout)
        if (Array.isArray(parsed) && parsed.length > 0) this.cachedWindowsAdapters = parsed
      } catch (err) {
        // Keep the previous details if PowerShell fails or times out
        console.warn('Could not query network adapters:', err)
      } finally {
        this.adaptersQuery = null
      }
    })()
    return this.adaptersQuery
  }

  public dispose() {
    if (this.speedTimer) {
      clearInterval(this.speedTimer)
      this.speedTimer = null
    }
  }
}
