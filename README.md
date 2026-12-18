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

## ⚠️ Common Beginner Mistakes (Read Before Deploying!)

1. **GitHub Pages Error: `No such file or directory - /github/workspace/docs`**
   - **Mistake:** Selecting `/docs` in GitHub Pages settings when your files are in the main (root) folder.
   - **Fix:** Go to **Settings → Pages** and change `/docs` to **`/ (root)`**.

2. **Opening `index.html` by double-clicking (`file://...`)**
   - **Mistake:** Opening `index.html` directly from your folder (`file:///D:/LanDrop/index.html`).
   - **Fix:** Direct-to-disk saving (`showSaveFilePicker`) and `WakeLock` only work on **`https://`** (GitHub Pages) or `http://localhost`.

3. **Clicking "Connect" on BOTH Phone and PC at the same time**
   - **Mistake:** Entering each other's Room Codes on both devices simultaneously.
   - **Fix:** Click **Connect on ONLY ONE device** (e.g., scan PC's QR from Phone, or enter PC's code on Phone).

4. **Uploading the `Received/` folder to GitHub**
   - **Mistake:** Dragging the entire `LanDrop` folder onto GitHub after testing, which leaks your received files.
   - **Fix:** Never upload `Received/` (it is listed in `.gitignore`).

5. **Windows Firewall blocking Phone in Hotspot Mode**
   - **Mistake:** Clicking "Cancel" on the Windows Security Firewall popup when starting `server.py`.
   - **Fix:** Tick both **Private** and **Public** networks and click **Allow access** so your Phone can reach port `8080`.

6. **Testing Pure WebRTC (`index.html`) on Phone's own Hotspot without TURN**
   - **Reality:** Android/iOS Hotspots isolate the phone's own gateway IP (`192.168.43.1`) from direct browser-to-browser WebRTC.
   - **Fix:** Use **Mode B (`start_landrop.bat`)** for Phone Hotspot transfers, or add a **TURN relay server** in `app.js` when deploying with your own domain.
