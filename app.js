// LanDrop — High-Speed P2P Large File Transfer (3–10+ GB)
// Uses:
// 1. PeerJS with serialization: 'raw' for direct RTCDataChannel ArrayBuffer streaming
// 2. File System Access API (showSaveFilePicker) on Receiver for Direct-to-Disk writes (zero RAM bloat)
// 3. 64 KB SCTP-safe chunks + 4 MB read batches + WebRTC bufferedAmount backpressure + 8 MB windowed ACKs
// 4. Screen WakeLock API to prevent mobile browsers from sleeping during multi-GB transfers

const CHUNK_SIZE = 256 * 1024;           // 256 KB per WebRTC message (fast on modern Chrome/Android)
const READ_BATCH_SIZE = 16 * 1024 * 1024; // 16 MB disk read batch on sender
const MAX_BUFFERED_AMOUNT = 12 * 1024 * 1024; // 12 MB WebRTC send buffer cap
const BUFFER_LOW_THRESHOLD = 4 * 1024 * 1024; // 4 MB low-water mark (keeps pipe full)
const ACK_INTERVAL_BYTES = 16 * 1024 * 1024; // Receiver ACKs every 16 MB written to disk
const MAX_UNACKED_BYTES = 48 * 1024 * 1024; // Pause sender if receiver disk is >48 MB behind
const WRITE_BATCH_BYTES = 4 * 1024 * 1024;  // Batch 4 MB per FileSystemWritableFileStream write

// DOM Elements
const statusBadge = document.getElementById("status-badge");
const browserWarning = document.getElementById("browser-warning");
const connectSection = document.getElementById("connect-section");
const transferSection = document.getElementById("transfer-section");
const myPeerIdEl = document.getElementById("my-peer-id");
const qrcodeEl = document.getElementById("qrcode");
const copyLinkBtn = document.getElementById("copy-link-btn");
const remoteIdInput = document.getElementById("remote-id-input");
const connectBtn = document.getElementById("connect-btn");
const connectStatus = document.getElementById("connect-status");
const hotspotFixBtn = document.getElementById("hotspot-fix-btn");
const connectedPeerLabel = document.getElementById("connected-peer-label");
const disconnectBtn = document.getElementById("disconnect-btn");
const dropZone = document.getElementById("drop-zone");
const fileInput = document.getElementById("file-input");
const selectFilesBtn = document.getElementById("select-files-btn");
const incomingOffersEl = document.getElementById("incoming-offers");
const transfersListEl = document.getElementById("transfers-list");

// State
let peer = null;
let conn = null;
let wakeLock = null;
let sendQueue = [];
let isSending = false;
let activeSendItem = null;
let currentSenderAckWaiter = null;

// Active receiver state (1 file streamed at a time per connection)
let rxState = null;

// Check File System Access API support
const supportsDirectDisk = typeof window.showSaveFilePicker === "function";
if (!supportsDirectDisk) {
  browserWarning.classList.remove("hidden");
}

function generateRoomId() {
  const num = Math.floor(1000 + Math.random() * 9000);
  return `LANDROP-${num}`;
}

function formatBytes(bytes) {
  if (bytes === 0) return "0 B";
  const k = 1024;
  const sizes = ["B", "KB", "MB", "GB", "TB"];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return `${(bytes / Math.pow(k, i)).toFixed(i >= 2 ? 2 : 0)} ${sizes[i]}`;
}

function formatTime(seconds) {
  if (!isFinite(seconds) || seconds < 0) return "--";
  if (seconds < 60) return `${Math.ceil(seconds)}s`;
  const m = Math.floor(seconds / 60);
  const s = Math.ceil(seconds % 60);
  return `${m}m ${s}s`;
}

async function requestWakeLock() {
  if ("wakeLock" in navigator && !wakeLock) {
    try {
      wakeLock = await navigator.wakeLock.request("screen");
      wakeLock.addEventListener("release", () => { wakeLock = null; });
    } catch {
      // Ignore if denied or unsupported
    }
  }
}

function releaseWakeLock() {
  if (wakeLock) {
    wakeLock.release().catch(() => {});
    wakeLock = null;
  }
}

// Initialize PeerJS
function initPeer() {
  const roomId = generateRoomId();
  peer = new Peer(roomId, {
    debug: 1,
    config: {
      iceCandidatePoolSize: 10,
      iceServers: [
        { urls: "stun:stun.l.google.com:19302" },
        { urls: "stun:stun1.l.google.com:19302" },
        { urls: "stun:stun.cloudflare.com:3478" }
      ]
    }
  });

  peer.on("open", (id) => {
    statusBadge.textContent = "Ready";
    statusBadge.className = "badge badge-ready";
    myPeerIdEl.textContent = id;

    const connectUrl = `${window.location.origin}${window.location.pathname}?connect=${encodeURIComponent(id)}`;
    qrcodeEl.innerHTML = "";
    new QRCode(qrcodeEl, {
      text: connectUrl,
      width: 160,
      height: 160,
      colorDark: "#0f172a",
      colorLight: "#ffffff"
    });

    copyLinkBtn.onclick = () => {
      navigator.clipboard.writeText(connectUrl);
      copyLinkBtn.textContent = "Copied!";
      setTimeout(() => (copyLinkBtn.textContent = "Copy Link"), 1500);
    };

    // Auto-connect if ?connect=ROOM_ID is in URL (from QR scan)
    const params = new URLSearchParams(window.location.search);
    const targetId = params.get("connect");
    if (targetId && targetId !== id) {
      remoteIdInput.value = targetId;
      connectToPeer(targetId);
    }
  });

  peer.on("connection", (incomingConn) => {
    if (conn && conn.open) {
      incomingConn.close();
      return;
    }
    setupConnection(incomingConn);
  });

  peer.on("disconnected", () => {
    statusBadge.textContent = "Reconnecting...";
    statusBadge.className = "badge badge-connecting";
    try { peer.reconnect(); } catch {}
  });

  peer.on("error", (err) => {
    console.error("PeerJS error:", err);
    statusBadge.textContent = `Error: ${err.type}`;
    statusBadge.className = "badge badge-error";
    connectStatus.textContent = `Connection error: ${err.message || err.type}`;
  });
}

function connectToPeer(targetId) {
  const cleanId = targetId.trim().toUpperCase();
  if (!cleanId) return;
  if (!peer || !peer.open) {
    connectStatus.textContent = "Not ready yet — wait for Ready badge.";
    return;
  }
  if (cleanId === peer.id) {
    connectStatus.textContent = "Cannot connect to your own Room Code. Enter the other device's code.";
    return;
  }
  if (conn) {
    try { conn.close(); } catch {}
    conn = null;
  }
  connectStatus.textContent = `1/3 Sending request to ${cleanId}...`;
  try {
    const outgoingConn = peer.connect(cleanId, {
      reliable: true
    });
    if (!outgoingConn) {
      connectStatus.textContent = "Error: peer.connect returned null.";
      return;
    }
    setupConnection(outgoingConn, true);
  } catch (err) {
    console.error("connectToPeer failed:", err);
    connectStatus.textContent = `Connect failed: ${err.message}`;
  }
}

function setupConnection(connection, isInitiator = false) {
  // Handle simultaneous connect from both sides cleanly
  if (conn && !conn.open && conn.peer === connection.peer && !isInitiator) {
    if (peer.id < connection.peer) {
      // Keep our outgoing connection, reject duplicate incoming
      connection.close();
      return;
    } else {
      // Accept incoming, close our outgoing
      try { conn.close(); } catch {}
    }
  }

  conn = connection;
  connectStatus.textContent = isInitiator
    ? `2/3 Negotiating P2P with ${conn.peer}...`
    : `Incoming connection from ${conn.peer}...`;

  // Monitor underlying WebRTC ICE state for clear diagnostics
  const attachIceMonitor = () => {
    const pc = conn && conn.peerConnection;
    if (!pc) return;
    pc.addEventListener("iceconnectionstatechange", () => {
      if (!conn || conn.open) return;
      const state = pc.iceConnectionState;
      connectStatus.textContent = `2/3 WebRTC ICE: ${state}...`;
      if (state === "failed") {
        connectStatus.textContent = `P2P failed (ICE: failed). Try "Unblock Hotspot Local IP" button above on both devices, or check Windows Firewall (Private network).`;
      }
    });
  };
  setTimeout(attachIceMonitor, 100);

  // Timeout warning if stuck at connecting for > 15s
  const connectTimer = setTimeout(() => {
    if (conn === connection && !connection.open) {
      const iceState = connection.peerConnection ? connection.peerConnection.iceConnectionState : "unknown";
      connectStatus.textContent = `Still waiting (ICE: ${iceState}). Tip: Click Connect on ONLY ONE device (e.g. only on Phone), or check if Hotspot has AP Isolation enabled.`;
    }
  }, 15000);

  conn.on("open", () => {
    clearTimeout(connectTimer);
    connectedPeerLabel.textContent = conn.peer;
    connectSection.classList.add("hidden");
    transferSection.classList.remove("hidden");
    connectStatus.textContent = "";

    // Configure low-water threshold on underlying RTCDataChannel
    if (conn.dataChannel) {
      conn.dataChannel.bufferedAmountLowThreshold = BUFFER_LOW_THRESHOLD;
    }
  });

  conn.on("data", handleIncomingData);

  conn.on("close", () => {
    clearTimeout(connectTimer);
    cleanupSession("Peer disconnected.");
  });

  conn.on("error", (err) => {
    clearTimeout(connectTimer);
    console.error("Connection error:", err);
    cleanupSession(`Connection error: ${err.message || err.type || "unknown"}`);
  });
}

function cleanupSession(message) {
  conn = null;
  isSending = false;
  sendQueue = [];
  if (rxState && rxState.writable) {
    rxState.writable.abort().catch(() => {});
  }
  rxState = null;
  releaseWakeLock();
  incomingOffersEl.innerHTML = "";
  transferSection.classList.add("hidden");
  connectSection.classList.remove("hidden");
  connectStatus.textContent = message || "";
}

// ==========================================
// SENDER LOGIC (Chunked Streaming + Backpressure)
// ==========================================

function queueFiles(files) {
  if (!conn || !conn.open) return;
  for (const file of files) {
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const item = { id, file, ui: null, cancelled: false };
    item.ui = createTransferCard(id, file.name, file.size, "Sending", () => {
      item.cancelled = true;
      item.ui.statusEl.textContent = "Cancelled";
      item.ui.etaEl.textContent = "--";
      sendControl({ type: "FILE_CANCEL", id });
    });
    sendQueue.push(item);
  }
  if (!isSending) {
    processSendQueue();
  }
}

async function processSendQueue() {
  if (isSending || sendQueue.length === 0) return;
  isSending = true;
  await requestWakeLock();

  while (sendQueue.length > 0 && conn && conn.open) {
    const item = sendQueue.shift();
    if (item.cancelled) continue;
    activeSendItem = item;
    await sendSingleFile(item);
    activeSendItem = null;
  }

  isSending = false;
  releaseWakeLock();
}

function sendControl(msg) {
  if (conn && conn.open) {
    conn.send(JSON.stringify(msg));
  }
}

async function waitForReceiverAccept(fileId) {
  return new Promise((resolve) => {
    window._pendingAcceptResolve = (acceptedId, accepted) => {
      if (acceptedId === fileId) {
        window._pendingAcceptResolve = null;
        resolve(accepted);
      }
    };
  });
}

async function waitForBufferLow(dc) {
  if (!dc || dc.bufferedAmount < MAX_BUFFERED_AMOUNT) return;
  return new Promise((resolve) => {
    let resolved = false;
    const done = () => {
      if (resolved) return;
      resolved = true;
      dc.removeEventListener("bufferedamountlow", done);
      resolve();
    };
    dc.addEventListener("bufferedamountlow", done);
    // Safety fallback poll in case browser misses event
    const check = () => {
      if (resolved) return;
      if (!conn || !conn.open || dc.bufferedAmount < BUFFER_LOW_THRESHOLD) {
        done();
      } else {
        setTimeout(check, 25);
      }
    };
    setTimeout(check, 25);
  });
}

async function sendSingleFile(item) {
  const { id, file, ui } = item;
  ui.statusEl.textContent = "Waiting for receiver to accept...";

  sendControl({
    type: "FILE_OFFER",
    id,
    name: file.name,
    size: file.size,
    mime: file.type || "application/octet-stream"
  });

  const accepted = await waitForReceiverAccept(id);
  if (!accepted || !conn || !conn.open) {
    ui.statusEl.textContent = "Declined by receiver";
    return;
  }

  const dc = conn.dataChannel;
  let offset = 0;
  let bytesAcked = 0;
  const startTime = performance.now();

  window._onSenderAck = (ackedBytes) => {
    bytesAcked = ackedBytes;
    if (currentSenderAckWaiter && offset - bytesAcked < MAX_UNACKED_BYTES) {
      const wake = currentSenderAckWaiter;
      currentSenderAckWaiter = null;
      wake();
    }
  };

  ui.statusEl.textContent = "Streaming...";

  while (offset < file.size && !item.cancelled && conn && conn.open) {
    const batchEnd = Math.min(offset + READ_BATCH_SIZE, file.size);
    const batchBuffer = await file.slice(offset, batchEnd).arrayBuffer();

    let batchPos = 0;
    while (batchPos < batchBuffer.byteLength && !item.cancelled && conn && conn.open) {
      // 1. WebRTC transport buffer backpressure
      if (dc && dc.bufferedAmount >= MAX_BUFFERED_AMOUNT) {
        await waitForBufferLow(dc);
      }

      // 2. Receiver disk-write backpressure
      if (offset - bytesAcked >= MAX_UNACKED_BYTES) {
        await new Promise((resolve) => {
          currentSenderAckWaiter = resolve;
          setTimeout(() => {
            if (currentSenderAckWaiter === resolve) {
              currentSenderAckWaiter = null;
              resolve();
            }
          }, 500);
        });
      }

      const sliceEnd = Math.min(batchPos + CHUNK_SIZE, batchBuffer.byteLength);
      const chunk = batchBuffer.slice(batchPos, sliceEnd);
      conn.send(chunk);

      batchPos = sliceEnd;
      offset += chunk.byteLength;

      // Update UI every ~1 MB
      if (offset % (1024 * 1024) < CHUNK_SIZE || offset === file.size) {
        updateTransferUI(ui, offset, file.size, startTime);
      }
    }
  }

  window._onSenderAck = null;

  if (!item.cancelled && conn && conn.open) {
    sendControl({ type: "FILE_END", id });
    ui.cancelBtn.style.display = "none";
    ui.barEl.style.width = "100%";
    ui.barEl.classList.add("done");
    const elapsed = (performance.now() - startTime) / 1000;
    const avgSpeed = formatBytes(file.size / Math.max(elapsed, 0.1));
    ui.statusEl.textContent = `Completed (${avgSpeed}/s avg)`;
    ui.etaEl.textContent = "Done";
  }
}

// ==========================================
// RECEIVER LOGIC (Direct-to-Disk Streaming)
// ==========================================

async function handleIncomingData(data) {
  // Control messages arrive as JSON strings
  if (typeof data === "string") {
    let msg;
    try {
      msg = JSON.parse(data);
    } catch {
      return;
    }

    if (msg.type === "FILE_OFFER") {
      showIncomingOffer(msg);
    } else if (msg.type === "FILE_ACCEPT") {
      if (window._pendingAcceptResolve) {
        window._pendingAcceptResolve(msg.id, msg.accepted);
      }
    } else if (msg.type === "ACK") {
      if (window._onSenderAck) {
        window._onSenderAck(msg.bytesReceived);
      }
    } else if (msg.type === "FILE_END") {
      await finalizeIncomingFile(msg.id);
    } else if (msg.type === "FILE_CANCEL") {
      handleRemoteCancel(msg.id);
    }
    return;
  }

  // Binary chunk arrives as ArrayBuffer (or Blob in some browsers)
  if (rxState) {
    const buffer = data instanceof Blob ? await data.arrayBuffer() : data;
    rxState.writeQueue = rxState.writeQueue.then(async () => {
      if (!rxState) return;
      if (rxState.writable) {
        rxState.writeBatch.push(buffer);
        rxState.writeBatchBytes += buffer.byteLength;
        if (rxState.writeBatchBytes >= WRITE_BATCH_BYTES) {
          await flushWriteBatch(rxState);
        }
      } else {
        rxState.memoryChunks.push(buffer);
      }
      rxState.bytesReceived += buffer.byteLength;
      rxState.bytesSinceAck += buffer.byteLength;

      if (rxState.bytesSinceAck >= ACK_INTERVAL_BYTES) {
        rxState.bytesSinceAck = 0;
        sendControl({ type: "ACK", id: rxState.id, bytesReceived: rxState.bytesReceived });
      }

      if (rxState.bytesReceived % (2 * 1024 * 1024) < CHUNK_SIZE || rxState.bytesReceived >= rxState.size) {
        updateTransferUI(rxState.ui, rxState.bytesReceived, rxState.size, rxState.startTime);
      }
    });
  }
}

async function flushWriteBatch(state) {
  if (!state.writable || state.writeBatch.length === 0) return;
  const blob = new Blob(state.writeBatch);
  state.writeBatch = [];
  state.writeBatchBytes = 0;
  await state.writable.write(blob);
}

function showIncomingOffer(offer) {
  const card = document.createElement("div");
  card.className = "offer-card";
  card.innerHTML = `
    <div>
      <div class="file-name">${escapeHtml(offer.name)}</div>
      <div class="file-meta">Incoming file &bull; ${formatBytes(offer.size)}</div>
    </div>
    <div style="display:flex; gap:0.5rem;">
      <button class="btn btn-success accept-btn">Save to Disk</button>
      <button class="btn btn-danger decline-btn">Decline</button>
    </div>
  `;

  card.querySelector(".accept-btn").onclick = async () => {
    let writable = null;
    if (supportsDirectDisk) {
      try {
        const handle = await window.showSaveFilePicker({
          suggestedName: offer.name
        });
        writable = await handle.createWritable();
      } catch (err) {
        if (err.name === "AbortError") return; // User cancelled picker
        console.error("SaveFilePicker error:", err);
      }
    }

    card.remove();
    await requestWakeLock();
    const ui = createTransferCard(offer.id, offer.name, offer.size, "Receiving", () => {
      sendControl({ type: "FILE_CANCEL", id: offer.id });
      handleRemoteCancel(offer.id);
    });
    ui.statusEl.textContent = writable ? "Streaming directly to disk..." : "Buffering in memory (fallback)...";

    rxState = {
      id: offer.id,
      name: offer.name,
      size: offer.size,
      writable,
      writeBatch: [],
      writeBatchBytes: 0,
      memoryChunks: writable ? null : [],
      bytesReceived: 0,
      bytesSinceAck: 0,
      startTime: performance.now(),
      writeQueue: Promise.resolve(),
      ui
    };

    sendControl({ type: "FILE_ACCEPT", id: offer.id, accepted: true });
  };

  card.querySelector(".decline-btn").onclick = () => {
    card.remove();
    sendControl({ type: "FILE_ACCEPT", id: offer.id, accepted: false });
  };

  incomingOffersEl.appendChild(card);
}

async function finalizeIncomingFile(id) {
  if (!rxState || rxState.id !== id) return;
  const state = rxState;
  await state.writeQueue;

  if (state.writable) {
    await flushWriteBatch(state);
    await state.writable.close();
  } else if (state.memoryChunks) {
    const blob = new Blob(state.memoryChunks);
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = state.name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  }

  state.ui.cancelBtn.style.display = "none";
  state.ui.barEl.style.width = "100%";
  state.ui.barEl.classList.add("done");
  const elapsed = (performance.now() - state.startTime) / 1000;
  const avgSpeed = formatBytes(state.size / Math.max(elapsed, 0.1));
  state.ui.statusEl.textContent = `Saved (${avgSpeed}/s avg)`;
  state.ui.etaEl.textContent = "Done";

  rxState = null;
  releaseWakeLock();
}

// ==========================================
// UI HELPERS & EVENT LISTENERS
// ==========================================

function handleRemoteCancel(id) {
  if (activeSendItem && activeSendItem.id === id) {
    activeSendItem.cancelled = true;
    activeSendItem.ui.statusEl.textContent = "Cancelled";
    activeSendItem.ui.etaEl.textContent = "--";
    activeSendItem.ui.cancelBtn.style.display = "none";
  }
  for (const item of sendQueue) {
    if (item.id === id) {
      item.cancelled = true;
      item.ui.statusEl.textContent = "Cancelled";
      item.ui.cancelBtn.style.display = "none";
    }
  }
  if (rxState && rxState.id === id) {
    const state = rxState;
    rxState = null;
    if (state.writable) {
      state.writable.abort().catch(() => {});
    }
    state.ui.statusEl.textContent = "Cancelled";
    state.ui.etaEl.textContent = "--";
    state.ui.cancelBtn.style.display = "none";
    releaseWakeLock();
  }
}

function createTransferCard(id, name, size, direction, onCancel) {
  const card = document.createElement("div");
  card.className = "transfer-card";
  card.innerHTML = `
    <div class="transfer-top">
      <span class="file-name">${direction === "Sending" ? "⬆️" : "⬇️"} ${escapeHtml(name)}</span>
      <div style="display:flex; align-items:center; gap:0.5rem;">
        <span class="file-meta">${formatBytes(size)}</span>
        <button class="btn btn-danger btn-small cancel-btn">Cancel</button>
      </div>
    </div>
    <div class="progress-bar-bg">
      <div class="progress-bar-fill"></div>
    </div>
    <div class="transfer-stats">
      <span class="status-msg">Preparing...</span>
      <span class="speed-msg">0 MB/s</span>
      <span class="eta-msg">ETA: --</span>
    </div>
  `;
  const cancelBtn = card.querySelector(".cancel-btn");
  cancelBtn.onclick = () => {
    cancelBtn.disabled = true;
    cancelBtn.textContent = "Cancelled";
    if (onCancel) onCancel();
  };
  transfersListEl.prepend(card);
  return {
    card,
    barEl: card.querySelector(".progress-bar-fill"),
    statusEl: card.querySelector(".status-msg"),
    speedEl: card.querySelector(".speed-msg"),
    etaEl: card.querySelector(".eta-msg"),
    cancelBtn
  };
}

function updateTransferUI(ui, doneBytes, totalBytes, startTime) {
  const pct = totalBytes > 0 ? Math.min(100, (doneBytes / totalBytes) * 100) : 100;
  const elapsed = (performance.now() - startTime) / 1000;
  const bps = elapsed > 0.2 ? doneBytes / elapsed : 0;
  const remaining = bps > 0 ? (totalBytes - doneBytes) / bps : 0;

  ui.barEl.style.width = `${pct.toFixed(1)}%`;
  ui.statusEl.textContent = `${pct.toFixed(1)}% (${formatBytes(doneBytes)} / ${formatBytes(totalBytes)})`;
  ui.speedEl.textContent = `${formatBytes(bps)}/s`;
  ui.etaEl.textContent = `ETA: ${formatTime(remaining)}`;
}

function escapeHtml(str) {
  return str.replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  }[c]));
}

// UI Events
if (hotspotFixBtn) {
  hotspotFixBtn.onclick = async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      stream.getTracks().forEach((t) => t.stop());
      hotspotFixBtn.textContent = "Local IP Exposed (Ready)";
      hotspotFixBtn.disabled = true;
      connectStatus.textContent = "Local IP unblocked for Hotspot P2P. Now click Connect.";
    } catch (err) {
      connectStatus.textContent = `Could not expose local IP: ${err.message}`;
    }
  };
}

connectBtn.onclick = () => connectToPeer(remoteIdInput.value);
remoteIdInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter") connectToPeer(remoteIdInput.value);
});

disconnectBtn.onclick = () => {
  if (conn) conn.close();
  cleanupSession("Disconnected.");
};

selectFilesBtn.onclick = () => fileInput.click();
fileInput.onchange = (e) => {
  if (e.target.files.length > 0) {
    queueFiles(e.target.files);
    fileInput.value = "";
  }
};

dropZone.addEventListener("dragover", (e) => {
  e.preventDefault();
  dropZone.classList.add("dragover");
});
dropZone.addEventListener("dragleave", () => dropZone.classList.remove("dragover"));
dropZone.addEventListener("drop", (e) => {
  e.preventDefault();
  dropZone.classList.remove("dragover");
  if (e.dataTransfer.files.length > 0) {
    queueFiles(e.dataTransfer.files);
  }
});

// Start
initPeer();
