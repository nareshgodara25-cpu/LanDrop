# ⚡ LanDrop — High-Speed P2P Large File Transfer (3–10+ GB)

Transfer massive files (**3–8 GB+**) wirelessly between your **Phone and PC** over your local Wi-Fi or Phone Hotspot — without crashing browser RAM, without uploading files to any cloud server, and with live **MB/s speed, ETA, and Cancel** support on both devices.

---

## 📸 Screenshots

### 1. Web Mode — QR Pairing (GitHub Pages / Chrome)
![LanDrop Web Pairing](screenshots/web-connect.png)

### 2. Web Mode — Connected P2P Transfer
![LanDrop P2P Transfer](screenshots/web-transfer.png)

### 3. Hotspot Mode — Local Chunked Server (`server.py` + `local.html`)
![LanDrop Hotspot UI](screenshots/hotspot-ui.png)

---

## 🚀 Why LanDrop Handles 3–10+ GB Without Freezing
Most online web transfer tools crash above 1–2 GB because they load the entire file into RAM (`Blob` / `ArrayBuffer`). LanDrop solves this with:
- **Direct-to-Disk Streaming (`showSaveFilePicker`)**: On PC (Chrome/Edge/Brave), incoming chunks are batched (4 MB) and written straight to disk instead of buffering in RAM.
- **Chunked File Reading (`file.slice`)**: Reads 16 MB batches and streams 256 KB WebRTC chunks (or 4 MB HTTP chunks in Hotspot Mode).
- **Dual Backpressure Control**: Pauses sending automatically if WebRTC buffers (12 MB) or disk writes (48 MB unacked) fall behind.
- **Screen Wake Lock**: Keeps the phone screen awake during long multi-GB transfers.
- **Cancel Anytime**: Cancel from either Phone or PC; incomplete `.part` files are cleaned up automatically.

---

## 🛠️ Two Ways to Run LanDrop

### Mode A: Pure Web Mode (Zero Install — Same Wi-Fi Router)
Best when both Phone and PC are connected to the **same Wi-Fi Modem / Router**:
1. Host `index.html`, `style.css`, and `app.js` on **GitHub Pages** (or any HTTPS host).
2. Open the URL in **Google Chrome / Edge** on PC.
3. Scan the QR code with your Phone camera (or enter the PC's Room Code on Phone) and click **Connect**.
4. Select your 3–8 GB+ file and click **Save to Disk** on PC.

### Mode B: Hotspot Mode (When PC is Connected to Your Phone's Hotspot)
Best when **your Phone is the Hotspot** (zero internet data used, 100% local speed):
1. Make sure **Python 3** is installed on your PC.
2. Double-click `start_landrop.bat` (or run `python server.py`).
3. Allow **Windows Firewall** access when prompted.
4. Scan the QR code shown on PC with your Phone camera.
5. Files stream in 4 MB chunks directly into `Received/` with **live progress + Cancel on both sides**.

---

## 🌐 How to Deploy on GitHub Pages (Step-by-Step)
1. Create a new GitHub repository (e.g. `landrop`).
2. Upload the required files (see list below).
3. Go to **Repository Settings → Pages**.
4. Under **Build and deployment → Branch**, select **`main`** and folder **`/ (root)`**, then click **Save**.
5. Wait 1–2 minutes for your live URL: `https://<your-username>.github.io/landrop/`.

---

## 🔧 Troubleshooting & FAQ

1. **GitHub Pages Build Error: `No such file or directory - /github/workspace/docs`**
   - Ensure **Settings → Pages → Build and deployment → Branch** is set to **`/ (root)`** instead of `/docs`.

2. **`Save to Disk` (`showSaveFilePicker`) or `WakeLock` not working locally**
   - Modern browser security restricts File System Access and WakeLock APIs to **`https://`** (e.g., GitHub Pages) or `http://localhost`. Do not open `index.html` directly via `file://`.

3. **Connection stuck at `Connecting...` in Web Mode**
   - Initiate the connection from **only one device** (scan the PC's QR code from your Phone, or enter the PC's Room Code on your Phone).

4. **Windows Firewall blocks Hotspot Mode (`server.py`)**
   - When starting `start_landrop.bat` for the first time, allow access on both **Private** and **Public** networks in the Windows Defender Firewall prompt so your Phone can reach port `8080`.

5. **Pure WebRTC (`index.html`) fails when PC is on the Phone's own Hotspot**
   - Android/iOS Hotspots isolate the phone's gateway interface (`192.168.43.1`) from direct browser-to-browser WebRTC. Use **Hotspot Mode (`start_landrop.bat`)** for zero-data local hotspot transfers, or configure a **TURN relay server** in `app.js` for custom domain deployments.
