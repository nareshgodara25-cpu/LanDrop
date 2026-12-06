# LanDrop — Direct P2P Large File Transfer (3–10+ GB)

A 100% static web app ready for **GitHub Pages** that transfers multi-gigabyte files directly between your Phone and PC over your local Wi-Fi or Phone Hotspot without crashing browser RAM.

## Why It Handles 3–10+ GB Files Without Freezing
- **Direct-to-Disk Streaming (`showSaveFilePicker`)**: On PC (Chrome, Edge, Brave), incoming chunks are written straight to disk instead of buffering in RAM.
- **Chunked File Reading (`file.slice`)**: The sender reads 4 MB batches and streams 64 KB SCTP-safe chunks.
- **Dual Backpressure Control**:
  1. WebRTC `bufferedAmountLowThreshold` pauses sending when the transport buffer hits 4 MB.
  2. Windowed ACKs every 8 MB ensure the sender pauses if disk writes fall more than 24 MB behind.
- **Screen Wake Lock**: Keeps the phone screen awake during long transfers.

