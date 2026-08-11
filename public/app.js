/* global io */
'use strict';

// ── Socket & state ──────────────────────────────────────────────────────────
const socket = io();

let localStream = null;
let peerConnection = null;
let isSearching = false;
let isConnected = false;

// ── ICE / STUN configuration ─────────────────────────────────────────────────
const RTC_CONFIG = {
  iceServers: [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
  ],
};

// ── DOM refs ─────────────────────────────────────────────────────────────────
const localVideo    = document.getElementById('local-video');
const strangerVideo = document.getElementById('stranger-video');
const overlay       = document.getElementById('stranger-overlay');
const statusIcon    = document.getElementById('status-icon');
const statusText    = document.getElementById('status-text');
const onlineCount   = document.getElementById('online-count');

const chatMessages  = document.getElementById('chat-messages');
const chatForm      = document.getElementById('chat-form');
const chatInput     = document.getElementById('chat-input');
const sendBtn       = document.getElementById('send-btn');

const startBtn      = document.getElementById('start-btn');
const nextBtn       = document.getElementById('next-btn');
const stopBtn       = document.getElementById('stop-btn');

// ── Helpers ───────────────────────────────────────────────────────────────────
function setOverlay(icon, text) {
  statusIcon.textContent = icon;
  // text is always a hardcoded literal string in this file – set via innerHTML
  // only for trusted bold/formatting, never for user-supplied content
  statusText.innerHTML = text;
  overlay.classList.remove('hidden');
}

function hideOverlay() {
  overlay.classList.add('hidden');
}

// addSystemMsg only accepts trusted literal strings from this source file.
// For user-sourced content, always use addChatBubble (which uses textContent).
function addSystemMsg(text) {
  const div = document.createElement('div');
  div.className = 'system-msg';
  div.innerHTML = text;
  chatMessages.appendChild(div);
  chatMessages.scrollTop = chatMessages.scrollHeight;
}

// Safely adds a user message bubble using textContent (XSS-safe).
function addChatBubble(text, from) {
  const div = document.createElement('div');
  div.className = `chat-bubble ${from}`;
  div.textContent = text;
  chatMessages.appendChild(div);
  chatMessages.scrollTop = chatMessages.scrollHeight;
}

function enableChat(enabled) {
  chatInput.disabled = !enabled;
  sendBtn.disabled   = !enabled;
  if (enabled) chatInput.focus();
}

function setButtons(state) {
  // states: 'idle' | 'searching' | 'connected'
  startBtn.disabled = state !== 'idle';
  nextBtn.disabled  = state !== 'connected';
  stopBtn.disabled  = state === 'idle';
}

// ── Local camera ─────────────────────────────────────────────────────────────
async function startLocalStream() {
  if (localStream) return true; // already acquired
  try {
    localStream = await navigator.mediaDevices.getUserMedia({ video: true, audio: true });
    localVideo.srcObject = localStream;
    return true;
  } catch (err) {
    const msg = document.createElement('div');
    msg.className = 'system-msg';
    msg.textContent = `⚠️ Camera/mic access denied: ${err.message}`;
    chatMessages.appendChild(msg);
    chatMessages.scrollTop = chatMessages.scrollHeight;
    return false;
  }
}

// ── WebRTC peer connection ────────────────────────────────────────────────────
function createPeerConnection() {
  closePeerConnection();

  peerConnection = new RTCPeerConnection(RTC_CONFIG);

  // Add local tracks
  if (localStream) {
    localStream.getTracks().forEach((track) => {
      peerConnection.addTrack(track, localStream);
    });
  }

  // Receive remote stream
  peerConnection.ontrack = (event) => {
    if (strangerVideo.srcObject !== event.streams[0]) {
      strangerVideo.srcObject = event.streams[0];
    }
  };

  // Send ICE candidates to signaling server
  peerConnection.onicecandidate = (event) => {
    if (event.candidate) {
      socket.emit('webrtc-ice-candidate', { candidate: event.candidate });
    }
  };

  peerConnection.onconnectionstatechange = () => {
    if (['disconnected', 'failed', 'closed'].includes(peerConnection.connectionState)) {
      handlePartnerDisconnect();
    }
  };

  return peerConnection;
}

function closePeerConnection() {
  if (peerConnection) {
    peerConnection.ontrack        = null;
    peerConnection.onicecandidate = null;
    peerConnection.onconnectionstatechange = null;
    peerConnection.close();
    peerConnection = null;
  }
  strangerVideo.srcObject = null;
}

// ── Chat session management ───────────────────────────────────────────────────
async function startSearch() {
  const ok = await startLocalStream();
  if (!ok) return;

  isSearching = true;
  isConnected = false;
  setOverlay('⏳', 'Looking for a stranger…');
  setButtons('searching');
  enableChat(false);
  addSystemMsg('🔍 Searching for a stranger…');
  socket.emit('find-partner');
}

function handlePartnerDisconnect() {
  if (!isConnected && !isSearching) return;
  closePeerConnection();
  isConnected = false;
  isSearching = false;
  setOverlay('💔', 'Stranger has disconnected. Press <strong>Start</strong> to find someone new.');
  setButtons('idle');
  enableChat(false);
  addSystemMsg('👋 Stranger disconnected.');
}

function handleStop() {
  socket.emit('stop');
  closePeerConnection();
  isConnected = false;
  isSearching = false;
  setOverlay('🎲', 'Press <strong>Start</strong> to meet someone');
  setButtons('idle');
  enableChat(false);
  addSystemMsg('🛑 You stopped the chat.');
}

// ── Button handlers ───────────────────────────────────────────────────────────
startBtn.addEventListener('click', () => {
  chatMessages.innerHTML = '';
  startSearch();
});

nextBtn.addEventListener('click', () => {
  chatMessages.innerHTML = '';
  socket.emit('stop');
  closePeerConnection();
  isConnected = false;
  startSearch();
});

stopBtn.addEventListener('click', handleStop);

// ── Chat form ─────────────────────────────────────────────────────────────────
chatForm.addEventListener('submit', (e) => {
  e.preventDefault();
  const text = chatInput.value.trim();
  if (!text || !isConnected) return;
  socket.emit('chat-message', text);
  chatInput.value = '';
});

// ── Socket events ─────────────────────────────────────────────────────────────
socket.on('online-count', (count) => {
  onlineCount.textContent = count;
});

socket.on('waiting', () => {
  isSearching = true;
  setOverlay('⏳', 'Waiting for a stranger…');
  setButtons('searching');
});

socket.on('start-chat', async ({ initiator }) => {
  isSearching = false;
  isConnected = true;

  createPeerConnection();
  hideOverlay();
  setButtons('connected');
  enableChat(true);
  addSystemMsg('🎉 You are now chatting with a random stranger!');

  if (initiator) {
    try {
      const offer = await peerConnection.createOffer();
      await peerConnection.setLocalDescription(offer);
      socket.emit('webrtc-offer', { sdp: peerConnection.localDescription });
    } catch (err) {
      const msg = document.createElement('div');
      msg.className = 'system-msg';
      msg.textContent = `⚠️ Failed to create offer: ${err.message}`;
      chatMessages.appendChild(msg);
      chatMessages.scrollTop = chatMessages.scrollHeight;
    }
  }
});

socket.on('webrtc-offer', async ({ sdp }) => {
  if (!peerConnection) return;
  try {
    await peerConnection.setRemoteDescription(new RTCSessionDescription(sdp));
    const answer = await peerConnection.createAnswer();
    await peerConnection.setLocalDescription(answer);
    socket.emit('webrtc-answer', { sdp: peerConnection.localDescription });
  } catch (err) {
    const msg = document.createElement('div');
    msg.className = 'system-msg';
    msg.textContent = `⚠️ Error handling offer: ${err.message}`;
    chatMessages.appendChild(msg);
    chatMessages.scrollTop = chatMessages.scrollHeight;
  }
});

socket.on('webrtc-answer', async ({ sdp }) => {
  if (!peerConnection) return;
  try {
    await peerConnection.setRemoteDescription(new RTCSessionDescription(sdp));
  } catch (err) {
    const msg = document.createElement('div');
    msg.className = 'system-msg';
    msg.textContent = `⚠️ Error handling answer: ${err.message}`;
    chatMessages.appendChild(msg);
    chatMessages.scrollTop = chatMessages.scrollHeight;
  }
});

socket.on('webrtc-ice-candidate', async ({ candidate }) => {
  if (!peerConnection) return;
  try {
    await peerConnection.addIceCandidate(new RTCIceCandidate(candidate));
  } catch (err) {
    // Benign if already closed
  }
});

socket.on('chat-message', ({ text, from }) => {
  addChatBubble(text, from);
});

socket.on('partner-disconnected', handlePartnerDisconnect);

socket.on('disconnect', () => {
  isConnected = false;
  isSearching = false;
  setOverlay('📡', 'Connection lost. Reload the page.');
  setButtons('idle');
  enableChat(false);
});
