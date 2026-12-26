<div align="center">

# 🌐 NetMerger

**A free, open-source download accelerator that combines multiple internet connections (Wi-Fi, Ethernet, Mobile USB Tethering) simultaneously for maximum download speed.**

[![Version](https://img.shields.io/badge/version-1.1.0-blue.svg?style=for-the-badge)](https://github.com/nafissami19/NetMerger/releases)
[![Platform](https://img.shields.io/badge/platform-Windows-0078D6.svg?style=for-the-badge&logo=windows)](https://github.com/nafissami19/NetMerger/releases)
[![Electron](https://img.shields.io/badge/Electron-45-47848F.svg?style=for-the-badge&logo=electron)](https://www.electronjs.org/)
[![React](https://img.shields.io/badge/React-18-61DAFB.svg?style=for-the-badge&logo=react)](https://react.dev/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.7-3178C6.svg?style=for-the-badge&logo=typescript)](https://www.typescriptlang.org/)
[![TailwindCSS](https://img.shields.io/badge/Tailwind-3.4-38B2AC.svg?style=for-the-badge&logo=tailwind-css)](https://tailwindcss.com/)
[![License](https://img.shields.io/badge/License-MIT-green.svg?style=for-the-badge)](LICENSE)
[![Zero AI](https://img.shields.io/badge/AI-Zero%20AI%20%7C%20100%25%20Local-purple.svg?style=for-the-badge)](https://github.com/nafissami19/NetMerger)

</div>

---

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshot-dark.png">
  <img src="docs/screenshot-light.png" alt="NetMerger combining Wi-Fi, Ethernet and a USB-tethered phone">
</picture>

<sub>Shown with sample data.</sub>

---

### 📖 The Backstory

> *"I was on vacation at my village home with painfully slow Wi-Fi and didn't feel like waiting hours to download a movie. So I built NetMerger to combine the bandwidth of three different network connections and use them together for downloading.*
>
> *It worked for me, so I made it public."*
>
> — **Nafis Sami** ([@nafissami19](https://github.com/nafissami19))

---

## 💡 The Problem NetMerger Solves

Every modern operating system (Windows, macOS, Linux) routes **100% of outbound internet traffic through a single default gateway** (usually whatever Wi-Fi or Ethernet connection connected first).

If you connect to your home Wi-Fi and simultaneously plug in your smartphone via USB with **USB Tethering** enabled, Windows detects both network cards—**but lets the second connection sit at 0% utilization**. Commercial "channel bonding" software often costs \$10 to \$50 per month, requires third-party VPN accounts, or demands expensive enterprise multi-WAN routers.

**NetMerger eliminates all of that.** It runs locally on your PC, directly binds outgoing TCP sockets to each physical network adapter's local IPv4 address, and slices downloads across all active adapters concurrently.

**100% free. No subscriptions. No VPN accounts. No cloud servers. Zero runtime AI.**

---

## ⚡ How It Works Under The Hood

```
                                  ┌── [Wi-Fi: 192.168.0.101] ──────→ Chunks 0, 3, 6... ──┐
                                  │                                                       │
Direct File URL (HTTP Range 206) ─┼── [USB Phone: 172.20.10.4] ────→ Chunks 1, 4, 7... ──┼──→ Final Merged File
                                  │                                                       │
                                  └── [Ethernet: 192.168.1.50] ────→ Chunks 2, 5, 8... ──┘
```

1. **HTTP Range Probing (`206 Partial Content`)**:
   Before initiating a download, NetMerger sends a 1-byte probe (`Range: bytes=0-0`). It detects whether the host supports chunked parallel downloads, inspects content headers (`Content-Length`, `ETag`, `Last-Modified`), and resolves redirect chains automatically.
2. **Local Socket Source Binding (`localAddress`)**:
   In Node.js, network sockets can be explicitly bound to an interface's local IP address (`localAddress: interfaceIp`). Worker sockets assigned to your Wi-Fi interface route strictly through Wi-Fi, while worker sockets assigned to your phone's USB tether route strictly through mobile data.
3. **Dynamic Work-Stealing Schedulers**:
   Files are divided into balanced 8 MB chunk slices. Slower adapters will never hold back faster ones—as soon as any worker on any connection finishes its assigned slice, it steals the next pending chunk from the queue.
4. **Resumable Part Assembly**:
   Each chunk downloads into a verified `.part` file. Upon 100% completion, chunks are sequentially assembled into your destination folder, and temporary parts are automatically cleaned up.

---

## ✨ Features

**Downloading**
- 🚀 **Combine connections**: Wi-Fi, Ethernet and a USB-tethered phone download parts of the same file at once.
- 🎬 **Videos too**: paste links from YouTube, TikTok, X, Reddit, Instagram, SoundCloud and more. Choose best quality, 1080p, 720p or MP3 audio. The bundled `yt-dlp` can be updated from Settings when a site changes.
- 📋 **Many at once**: paste or drop several links together. A queue runs as many at a time as you choose.
- 🔄 **Nothing is lost**: pause, resume, and pick up unfinished downloads after a restart. Partly downloaded chunks continue where they stopped.
- 🧩 **Intact files**: every chunk is checked for its exact size, a file that changed on the server is noticed, and existing files are never overwritten.

**Your connections**
- 🎚️ **Speed limit per connection**, so a download leaves room for everything else.
- 📶 **Data use per connection this month**, to keep an eye on mobile data.
- 🔌 **Switch connections on and off mid-download.** Adapters without internet access are left out automatically.

**The app**
- 📊 **See who delivers what**: each connection has its own colour, in the live flow, the speed graph and the map of every file.
- 🔔 Notifications, taskbar progress, and light and dark themes that follow Windows.
- 🛡️ **Private**: no telemetry, no tracking, no accounts, no AI.

---

## 📱 How to Use (Step-by-Step)

### Step 1: Connect Your Internet Connections
1. Keep your PC connected to your normal **Home Wi-Fi** or **Ethernet**.
2. Connect your smartphone (Android or iPhone) to your PC using a USB cable.
3. On your phone:
   - **Android**: Go to *Settings → Network & Internet / Hotspot & Tethering → Turn on **USB Tethering***.
   - **iPhone**: Go to *Settings → Personal Hotspot → Turn on **Allow Others to Join*** (choose USB only if prompted).

### Step 2: Launch NetMerger
Open NetMerger. Within 2 seconds, you will see all active network adapters listed at the top, each with its own color.

### Step 3: Add a Download
1. Paste a link anywhere in the window, drop one onto it, or click **Add downloads** (`Ctrl+N`).
2. NetMerger looks up the name and size, and tells you whether all connections can be used.
3. Click **Download**.

### Step 4: Watch the Speeds Combine
The strands at the top show how much each connection contributes to the total. Open a download's details to see which connection delivered each part of the file.

---

## 📥 Installation & Downloads

Pre-built binaries for 64-bit Windows are available on the [Releases](https://github.com/nafissami19/NetMerger/releases) page:

| Package Type | Description |
| :--- | :--- |
| **`NetMerger 1.1.0.exe`** | **Portable Executable**: Zero installation needed. Just double-click and run from anywhere (or run directly from a USB flash drive). |
| **`NetMerger Setup 1.1.0.exe`** | **Windows Installer (NSIS)**: Installs NetMerger to your PC and creates Start Menu & Desktop shortcuts. |

---

## 🛠️ Building from Source

### Prerequisites
- **Operating System**: Windows 10 or Windows 11 (64-bit)
- **Node.js**: v22.12.0 or higher
- **Git**

### 1. Clone the repository
```bash
git clone https://github.com/nafissami19/NetMerger.git
cd NetMerger
```

### 2. Install dependencies
```bash
npm install
```

### 3. Run in development mode (with HMR)
```bash
npm run dev
```

### 4. Run the tests
```bash
npm test
```

### 5. Build Windows installer & portable binaries
```bash
npm run build:win
```
The compiled binaries will be output directly into the `dist/` directory:
- `dist/NetMerger 1.1.0.exe` (Standalone Portable)
- `dist/NetMerger Setup 1.1.0.exe` (Installer)
- `dist/win-unpacked/NetMerger.exe` (Unpacked Directory)

---

## 🏗️ Project Architecture

```
NetMerger/
├── bin/yt-dlp.exe                   # Video engine that ships with the app
├── build/                           # App icon
├── src/
│   ├── main/                        # Electron main process
│   │   ├── download/
│   │   │   ├── downloadManager.ts   # Download list, queue, merging of chunks
│   │   │   ├── transfer.ts          # Hands chunks to connections, retries, rescues slow ones
│   │   │   ├── chunkDownloader.ts   # One ranged HTTP request bound to one adapter
│   │   │   ├── probe.ts             # Name, size and range support of a link
│   │   │   ├── mediaExtractor.ts    # yt-dlp and ffmpeg
│   │   │   ├── filenames.ts         # Safe, unique file names
│   │   │   └── view.ts              # Compact progress data for the UI
│   │   ├── network/interfaces.ts    # Adapter discovery, speeds and limits
│   │   ├── settings.ts              # Settings, adapter colors, monthly data use
│   │   ├── api.ts                   # Everything the UI can call
│   │   ├── apiServer.ts             # The same API over HTTP, development only
│   │   └── index.ts                 # Window, notifications, taskbar
│   ├── preload/index.ts             # Exposes the API to the UI
│   ├── renderer/src/                # React + Tailwind UI
│   │   ├── App.tsx
│   │   └── components/              # MergePanel, ThroughputChart, DownloadRow, ChunkMap, dialogs
│   └── shared/types.ts              # Types and the API contract
└── tests/engine.test.mjs            # End-to-end tests against a local server
```

---

## ❓ Frequently Asked Questions (FAQ)

#### Q: Do I need a special router or expensive network switch?
**A:** No. NetMerger operates purely on software socket binding on your PC. You can combine a standard home Wi-Fi network with your mobile phone's 4G/5G data over a standard USB cable.

#### Q: Does this work with any download link?
**A:** Multi-network parallel acceleration works with any server that supports HTTP Range requests (`206 Partial Content`), which is standard across most file hosts, CDNs, GitHub releases, Google Drive direct links, ISO mirrors, and archives. For servers that only support single-stream downloads or media streams, NetMerger automatically downloads over your fastest active adapter without failing.

#### Q: Will this use my mobile data?
**A:** Only when USB Tethering is plugged in and enabled on your phone. If you have limited cellular data, you can toggle off the USB adapter anytime directly from the NetMerger dashboard using its switch, or give it a speed limit.

#### Q: Is there any AI or tracking in NetMerger?
**A:** No. NetMerger uses **zero AI, zero telemetry, and zero tracking**. All network routing, chunk scheduling, and media stream extractions execute 100% locally on your machine.

---

## 📄 License

This project is licensed under the **MIT License** — see the [LICENSE](LICENSE) file for details.

---

<div align="center">

Made by [Nafis Sami](https://github.com/nafissami19)

 **If NetMerger saved your time, its my pleasure**

</div>
