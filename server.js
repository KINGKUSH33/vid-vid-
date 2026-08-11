const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');

const app = express();
const server = http.createServer(app);
// Only allow connections from the same origin (frontend is served by this server)
const ALLOWED_ORIGIN = process.env.ALLOWED_ORIGIN || null;
const io = new Server(server, {
  cors: ALLOWED_ORIGIN
    ? { origin: ALLOWED_ORIGIN, methods: ['GET', 'POST'] }
    : false,
});

app.use(express.static(path.join(__dirname, 'public')));

// Queue of sockets waiting for a partner
const waitingQueue = [];

// Map of socket.id -> partner socket.id
const activePairs = new Map();

function removeFromQueue(socketId) {
  const index = waitingQueue.indexOf(socketId);
  if (index !== -1) {
    waitingQueue.splice(index, 1);
  }
}

function disconnectPair(socketId) {
  const partnerId = activePairs.get(socketId);
  if (partnerId) {
    activePairs.delete(socketId);
    activePairs.delete(partnerId);

    const partnerSocket = io.sockets.sockets.get(partnerId);
    if (partnerSocket) {
      partnerSocket.emit('partner-disconnected');
    }
  }
}

io.on('connection', (socket) => {
  console.log(`[+] Connected: ${socket.id} (online: ${io.sockets.sockets.size})`);
  io.emit('online-count', io.sockets.sockets.size);

  // Client wants to be matched with a random stranger
  socket.on('find-partner', () => {
    // Disconnect from any existing partner first
    disconnectPair(socket.id);

    // If there's someone waiting, pair immediately
    if (waitingQueue.length > 0) {
      const partnerId = waitingQueue.shift();
      const partnerSocket = io.sockets.sockets.get(partnerId);

      if (!partnerSocket) {
        // Partner disconnected while waiting – try again
        socket.emit('waiting');
        waitingQueue.push(socket.id);
        return;
      }

      activePairs.set(socket.id, partnerId);
      activePairs.set(partnerId, socket.id);

      // The initiator (this socket) creates the WebRTC offer
      socket.emit('start-chat', { initiator: true });
      partnerSocket.emit('start-chat', { initiator: false });
    } else {
      // Nobody waiting – join the queue
      waitingQueue.push(socket.id);
      socket.emit('waiting');
    }
  });

  // WebRTC signaling: relay offer/answer/candidates between partners
  socket.on('webrtc-offer', (data) => {
    const partnerId = activePairs.get(socket.id);
    if (partnerId) {
      io.to(partnerId).emit('webrtc-offer', data);
    }
  });

  socket.on('webrtc-answer', (data) => {
    const partnerId = activePairs.get(socket.id);
    if (partnerId) {
      io.to(partnerId).emit('webrtc-answer', data);
    }
  });

  socket.on('webrtc-ice-candidate', (data) => {
    const partnerId = activePairs.get(socket.id);
    if (partnerId) {
      io.to(partnerId).emit('webrtc-ice-candidate', data);
    }
  });

  // Text chat message relay
  socket.on('chat-message', (message) => {
    const partnerId = activePairs.get(socket.id);
    if (partnerId && typeof message === 'string' && message.trim().length > 0) {
      // Truncate only; the client renders via textContent so no HTML escaping needed
      const safeMessage = message.substring(0, 500);
      io.to(partnerId).emit('chat-message', { text: safeMessage, from: 'stranger' });
      socket.emit('chat-message', { text: safeMessage, from: 'me' });
    }
  });

  // Client explicitly stops / moves to next person
  socket.on('stop', () => {
    disconnectPair(socket.id);
    removeFromQueue(socket.id);
  });

  socket.on('disconnect', () => {
    disconnectPair(socket.id);
    removeFromQueue(socket.id);
    const remaining = io.sockets.sockets.size;
    console.log(`[-] Disconnected: ${socket.id} (online: ${remaining})`);
    io.emit('online-count', remaining);
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log(`vid-vid server running at http://localhost:${PORT}`);
});
