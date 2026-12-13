# FyxOr NetMap — Linux Desktop App

You can run **FyxOr NetMap** on Linux in two ways:

## Option 1: Install Directly as a Standalone Desktop App (Chromium / Chrome / Edge)
1. Open **FyxOr NetMap** in a Chromium-based browser on Linux.
2. Click **Install Desktop App** in the workspace toolbar (or the install icon in the browser address bar).
3. It creates a native Linux desktop window and launcher icon with offline caching.

## Option 2: Package as a Native `.AppImage` or `.deb` (Electron)
On a Linux workstation with Node.js 22+:

```bash
# 1. Build the frontend bundle from the project root
npm install
npm run build

# 2. Install Electron packager in desktop/ and launch or build
cd desktop
npm install
npm start            # Run immediately as a Linux desktop window
npm run build:appimage
npm run build:deb
```

Install the included `.desktop` entry for manual launches:
```bash
cp fyxor-netmap.desktop ~/.local/share/applications/
```
