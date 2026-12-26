import { execFile } from 'node:child_process'
import { networkInterfaces } from 'node:os'
import { promisify } from 'node:util'
import type { NetworkInterfaceInfo, NetworkInterfaceKind } from '../../shared/types'

const execFileAsync = promisify(execFile)

interface WindowsAdapter {
  Name: string
  InterfaceDescription: string
  /** Lowest metric of its internet routes, null when it has none */
  RouteMetric: number | null
}

const PRESET_COLORS = [
  '#3b82f6', // Bright Blue
  '#10b981', // Emerald Green
  '#f59e0b', // Amber
  '#8b5cf6', // Violet
  '#ec4899', // Pink
  '#06b6d4', // Cyan
  '#f97316'  // Orange
]

export class NetworkManager {
  private interfaces: Map<string, NetworkInterfaceInfo> = new Map()
  /** Adapters the user switched on or off by hand, by adapter name */
  private userChoices: Map<string, boolean> = new Map()
  private routeMetrics: Map<string, number> = new Map()
  private customColors: Map<string, string> = new Map()
  private byteCounters: Map<string, { currentWindowBytes: number; totalBytes: number }> = new Map()
  private speedTimer: NodeJS.Timeout | null = null
  private cachedWindowsAdapters: WindowsAdapter[] = []
  private lastAdaptersQueryTime = 0
  private adaptersQuery: Promise<void> | null = null
  private static readonly ADAPTER_CACHE_TTL_MS = 30000
  private static readonly ADAPTER_RETRY_MS = 5000

  constructor() {
    this.startSpeedTracker()
  }

  public recordBytes(interfaceId: string, bytes: number) {
    let counter = this.byteCounters.get(interfaceId)
    if (!counter) {
      counter = { currentWindowBytes: 0, totalBytes: 0 }
      this.byteCounters.set(interfaceId, counter)
    }
    counter.currentWindowBytes += bytes
    counter.totalBytes += bytes

    const iface = this.interfaces.get(interfaceId)
    if (iface) {
      iface.totalBytesDownloaded = counter.totalBytes
    }
  }

  private startSpeedTracker() {
    this.speedTimer = setInterval(() => {
      for (const [id, iface] of this.interfaces.entries()) {
        const counter = this.byteCounters.get(id)
        if (counter) {
          iface.currentSpeedBps = counter.currentWindowBytes
          counter.currentWindowBytes = 0
        } else {
          iface.currentSpeedBps = 0
        }
      }
    }, 1000)
    this.speedTimer.unref()
  }

  public async refreshInterfaces(): Promise<NetworkInterfaceInfo[]> {
    const windowsAdapters = await this.queryWindowsAdapters()
    const rawInterfaces = networkInterfaces()
    const seen = new Set<string>()

    const results: NetworkInterfaceInfo[] = []
    let colorIndex = 0

    for (const [osName, infos] of Object.entries(rawInterfaces)) {
      if (!infos) continue

      for (const info of infos) {
        // Skip internal/loopback and non-IPv4 addresses for standard direct socket binding
        if (info.internal || info.family !== 'IPv4') continue

        const winAdapter = windowsAdapters.find(
          (a) => a.Name.toLowerCase() === osName.toLowerCase()
        )

        const description = winAdapter?.InterfaceDescription || osName
        const kind = this.classifyKind(osName, description)
        const id = `${osName}_${info.address}`

        // Adapters without an internet route (VPN meshes, virtual switches) start switched off
        const metric = winAdapter?.RouteMetric
        const hasInternetRoute = winAdapter ? metric !== null : undefined
        const isEnabled = this.userChoices.get(osName) ?? hasInternetRoute !== false
        this.routeMetrics.set(id, metric ?? Number.MAX_SAFE_INTEGER)
        const assignedColor =
          this.customColors.get(id) || PRESET_COLORS[colorIndex % PRESET_COLORS.length]
        colorIndex++

        const counter = this.byteCounters.get(id) || { currentWindowBytes: 0, totalBytes: 0 }

        const ifaceInfo: NetworkInterfaceInfo = {
          id,
          name: osName,
          description,
          ip: info.address,
          kind,
          hasInternetRoute,
          enabled: isEnabled,
          color: assignedColor,
          currentSpeedBps: this.interfaces.get(id)?.currentSpeedBps || 0,
          totalBytesDownloaded: counter.totalBytes
        }

        this.interfaces.set(id, ifaceInfo)
        results.push(ifaceInfo)
        seen.add(id)
      }
    }

    // Forget adapters that were unplugged or got a new address
    for (const id of this.interfaces.keys()) {
      if (!seen.has(id)) this.interfaces.delete(id)
    }

    return results
  }

  /** Enabled adapters, the one Windows itself prefers first. */
  public getActiveInterfaces(): NetworkInterfaceInfo[] {
    const metric = (i: NetworkInterfaceInfo) => this.routeMetrics.get(i.id) ?? Number.MAX_SAFE_INTEGER
    return Array.from(this.interfaces.values())
      .filter((i) => i.enabled)
      .sort((a, b) => metric(a) - metric(b))
  }

  public toggleInterface(id: string, enabled: boolean): void {
    const iface = this.interfaces.get(id)
    if (iface) {
      iface.enabled = enabled
      this.userChoices.set(iface.name, enabled)
    }
  }

  public setInterfaceColor(id: string, color: string): void {
    this.customColors.set(id, color)
    const iface = this.interfaces.get(id)
    if (iface) {
      iface.color = color
    }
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
