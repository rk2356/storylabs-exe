# Storylabs Desktop v1.0

Free Windows Desktop AI Video Studio with **Lumos Pro-style dark UI** and **G-Labs-style Google Flow Chrome Profile Login** (no browser extension required).

## Features Included in v1.0
- **Lumos-grade Dark Purple UI:** Embedded 3D Storylabs S-logo, golden cursor hover glow, concentric click ripple animation, collapsible sidebar, Reference mode, Batch (10+ prompts) mode, Outputs / Resolution / Ratio selectors, Story Bot, Live Queue, and Clip History.
- **G-Labs-style Real Chrome Login (Multi-Account):** Launches your PC's real Google Chrome with isolated persistent profiles (`Flow Account 1`, `Flow Account 2`, ...). Sign in once on Google's real page — zero "browser not secure" blocks and zero manual extension pairing.
- **Attempt-Bound Batch Engine:** Strictly correlates every generated video to its own `attemptId` and prompt, recovers interrupted scenes safely on restart, and saves MP4 clips directly to your PC output folder (`Documents/Storylabs/Outputs`).

## Option A: Run Directly on Your Windows PC
1. Install **Node.js 20+** (if not already installed).
2. Extract this ZIP and open Terminal / PowerShell inside the folder.
3. Run:
   ```bash
   npm install
   npm start
   ```
4. To build `Storylabs Setup 1.0.0.exe` and `Storylabs-1.0.0-Portable.exe` locally:
   ```bash
   npm run dist:win
   ```
   Output `.exe` files appear inside the `release/` folder.

## Option B: Auto-Build Windows `.exe` Free on GitHub Actions
1. Upload all files in this ZIP to a new GitHub repository.
2. Go to the **Actions** tab → **Build Storylabs Windows EXE** → run or wait ~2 minutes.
3. Download **`Storylabs-Windows-v1.0`** artifact containing both `Storylabs Setup 1.0.0.exe` and `Storylabs-1.0.0-Portable.exe`.

## First-Time Google Flow Login
1. Open **Storylabs** and click **Connect Google Flow** (or **Flow Accounts**).
2. Click **Open Chrome & Login** — your real Chrome opens with a dedicated Storylabs profile.
3. Sign in to Google Flow, open a video project, and select **Video** mode.
4. Return to Storylabs and click **Check Connection**. Once connected, test 1 prompt first, then run your 10-prompt batch!

## Automated Tests
Run the included out-of-order correlation, crash-recovery, and multi-account test suite:
```bash
npm test
```
