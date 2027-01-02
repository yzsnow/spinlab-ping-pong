const http = require('node:http');
const crypto = require('node:crypto');
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const MAX_WS_PAYLOAD_BYTES = 256 * 1024;

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.wasm': 'application/wasm',
  '.task': 'application/octet-stream',
  '.mp3': 'audio/mpeg',
  '.ogg': 'audio/ogg',
  '.wav': 'audio/wav',
};

const VIRTUAL_ADAPTER_RE =
  /vethernet|wsl|hyper-v|vmware|virtualbox|vbox|docker|tailscale|zerotier|radmin|hamachi|tun|tap|loopback|clash|mihomo|sing-box|meta|wintun/i;

function getLanAddresses() {
  const ifaces = os.networkInterfaces();
  const list = [];
  for (const [name, entries] of Object.entries(ifaces)) {
    if (!entries) continue;
    for (const info of entries) {
      if (info.family !== 'IPv4' || info.internal) continue;
      if (!info.address || info.address.startsWith('169.254.')) continue;
      const isVirtual = VIRTUAL_ADAPTER_RE.test(name);
      list.push({ name, address: info.address, isVirtual });
    }
  }

  const score = (item) => {
    let s = 0;
    if (!item.isVirtual) s += 100;
    if (/wi-?fi|wlan|wireless|无线/i.test(item.name)) s += 25;
    if (/ethernet|eth|以太网/i.test(item.name)) s += 15;
    if (item.address.startsWith('192.168.')) s += 20;
    else if (item.address.startsWith('10.')) s += 12;
    else if (/^172\.(1[6-9]|2\d|3[0-1])\./.test(item.address)) s += 10;
    return s;
  };

  list.sort((a, b) => score(b) - score(a));
  return list;
}

function encodeWsFrame(opcode, payloadBuf) {
  const len = payloadBuf.length;
  let header;
  if (len < 126) {
    header = Buffer.allocUnsafe(2);
    header[0] = 0x80 | opcode;
    header[1] = len;
  } else if (len < 65536) {
    header = Buffer.allocUnsafe(4);
    header[0] = 0x80 | opcode;
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.allocUnsafe(10);
    header[0] = 0x80 | opcode;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([header, payloadBuf]);
}

function acceptWebSocket(req, socket, head) {
  const key = req.headers['sec-websocket-key'];
  if (!key || typeof key !== 'string') {
    socket.write('HTTP/1.1 400 Bad Request\r\n\r\n');
    socket.destroy();
    return null;
  }

  const accept = crypto
    .createHash('sha1')
    .update(key + WS_GUID)
    .digest('base64');

  socket.write(
    [
      'HTTP/1.1 101 Switching Protocols',
      'Upgrade: websocket',
      'Connection: Upgrade',
      `Sec-WebSocket-Accept: ${accept}`,
      '\r\n',
    ].join('\r\n'),
  );
  socket.setNoDelay(true);

  let closed = false;
  let buffer = head && head.length > 0 ? Buffer.from(head) : Buffer.alloc(0);
  let fragOpcode = 0;
  let fragChunks = [];
  const messageListeners = [];
  const closeListeners = [];

  const emitClose = () => {
    if (closed) return;
    closed = true;
    clearInterval(pingTimer);
    for (const cb of closeListeners) {
      try {
        cb();
      } catch {
        // Ignore listener errors
      }
    }
  };

  const emitMessage = (text) => {
    for (const cb of messageListeners) {
      try {
        cb(text);
      } catch {
        // Ignore listener errors
      }
    }
  };

  const sendFrame = (opcode, data) => {
    if (closed || socket.destroyed) return false;
    try {
      const buf = Buffer.isBuffer(data) ? data : Buffer.from(String(data), 'utf8');
      socket.write(encodeWsFrame(opcode, buf));
      return true;
    } catch {
      emitClose();
      return false;
    }
  };

  const close = (code = 1000, reason = '') => {
    if (closed) return;
    const reasonBuf = Buffer.from(reason, 'utf8').subarray(0, 120);
    const payload = Buffer.allocUnsafe(2 + reasonBuf.length);
    payload.writeUInt16BE(code, 0);
    reasonBuf.copy(payload, 2);
    sendFrame(0x8, payload);
    emitClose();
    try {
      socket.end();
    } catch {
      socket.destroy();
    }
  };

  const parseBuffer = () => {
    while (buffer.length >= 2) {
      const b0 = buffer[0];
      const b1 = buffer[1];
      const fin = (b0 & 0x80) !== 0;
      const opcode = b0 & 0x0f;
      const masked = (b1 & 0x80) !== 0;
      let payloadLen = b1 & 0x7f;
      let offset = 2;

      if (payloadLen === 126) {
        if (buffer.length < 4) return;
        payloadLen = buffer.readUInt16BE(2);
        offset = 4;
      } else if (payloadLen === 127) {
        if (buffer.length < 10) return;
        const bigLen = buffer.readBigUInt64BE(2);
        if (bigLen > BigInt(MAX_WS_PAYLOAD_BYTES)) {
          close(1009, 'Message too large');
          return;
        }
        payloadLen = Number(bigLen);
        offset = 10;
      }

      if (payloadLen > MAX_WS_PAYLOAD_BYTES) {
        close(1009, 'Message too large');
        return;
      }

      const maskBytes = masked ? 4 : 0;
      const frameEnd = offset + maskBytes + payloadLen;
      if (buffer.length < frameEnd) return;

      const mask = masked ? buffer.subarray(offset, offset + 4) : null;
      const raw = buffer.subarray(offset + maskBytes, frameEnd);
      const payload = Buffer.allocUnsafe(payloadLen);
      if (mask) {
        for (let i = 0; i < payloadLen; i++) {
          payload[i] = raw[i] ^ mask[i & 3];
        }
      } else {
        raw.copy(payload);
      }

      buffer = buffer.subarray(frameEnd);

      if (opcode === 0x8) {
        emitClose();
        try {
          socket.end();
        } catch {
          socket.destroy();
        }
        return;
      }
      if (opcode === 0x9) {
        sendFrame(0xa, payload);
        continue;
      }
      if (opcode === 0xa) {
        continue;
      }

      if (opcode === 0x0) {
        fragChunks.push(payload);
        if (fin) {
          const full = Buffer.concat(fragChunks);
          const orig = fragOpcode;
          fragChunks = [];
          fragOpcode = 0;
          if (orig === 0x1) {
            emitMessage(full.toString('utf8'));
          }
        }
      } else if (opcode === 0x1) {
        if (fin) {
          emitMessage(payload.toString('utf8'));
        } else {
          fragOpcode = 0x1;
          fragChunks = [payload];
        }
      }
    }
  };

  socket.on('data', (chunk) => {
    if (closed) return;
    buffer = buffer.length === 0 ? chunk : Buffer.concat([buffer, chunk]);
    parseBuffer();
  });
  socket.on('close', emitClose);
  socket.on('end', emitClose);
  socket.on('error', emitClose);

  const pingTimer = setInterval(() => {
    if (closed || socket.destroyed) {
      clearInterval(pingTimer);
      return;
    }
    sendFrame(0x9, Buffer.alloc(0));
  }, 15000);
  if (typeof pingTimer.unref === 'function') pingTimer.unref();

  if (buffer.length > 0) {
    parseBuffer();
  }

  return {
    get closed() {
      return closed;
    },
    sendText: (text) => sendFrame(0x1, text),
    sendJson: (obj) => sendFrame(0x1, JSON.stringify(obj)),
    close,
    onMessage: (cb) => messageListeners.push(cb),
    onClose: (cb) => closeListeners.push(cb),
    remoteAddress: req.socket?.remoteAddress || '',
  };
}

function generateRoomCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let out = '';
  for (let i = 0; i < 4; i++) {
    out += chars[crypto.randomInt(0, chars.length)];
  }
  return out;
}

function isLoopbackAddress(addr) {
  if (!addr) return false;
  return addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1';
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > 32 * 1024) {
        reject(new Error('Body too large'));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        const text = Buffer.concat(chunks).toString('utf8').trim();
        resolve(text ? JSON.parse(text) : {});
      } catch (err) {
        reject(err);
      }
    });
    req.on('error', reject);
  });
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function normalizeConfig(raw) {
  const targetPoints = Number(raw?.targetPoints) === 5 ? 5 : 11;
  const bo = Number(raw?.bestOfGames);
  const bestOfGames = bo === 1 ? 1 : bo === 5 ? 5 : 3;
  const hostName =
    typeof raw?.hostName === 'string' && raw.hostName.trim()
      ? raw.hostName.trim().slice(0, 16)
      : '主机 P1';
  return {
    targetPoints,
    bestOfGames,
    realisticSpin: Boolean(raw?.realisticSpin),
    feverEnabled: raw?.feverEnabled !== false,
    hostName,
  };
}

function createLanRoomHub() {
  const state = {
    active: false,
    roomCode: '',
    config: normalizeConfig({}),
    hostWs: null,
    guestWs: null,
    status: 'idle', // 'idle' | 'waiting' | 'playing'
  };

  function getStatus() {
    return {
      active: state.active,
      roomCode: state.roomCode,
      hostName: state.config.hostName,
      config: state.config,
      hostConnected: Boolean(state.hostWs && !state.hostWs.closed),
      guestConnected: Boolean(state.guestWs && !state.guestWs.closed),
      status: state.status,
    };
  }

  function openRoom(rawConfig) {
    if (state.guestWs && !state.guestWs.closed) {
      state.guestWs.sendJson({ type: 'lan_room_closed' });
      state.guestWs.close(1000, 'Room reset');
    }
    if (state.hostWs && !state.hostWs.closed) {
      state.hostWs.close(1000, 'Room reset');
    }
    state.active = true;
    state.roomCode = generateRoomCode();
    state.config = normalizeConfig(rawConfig);
    state.hostWs = null;
    state.guestWs = null;
    state.status = 'waiting';
    return getStatus();
  }

  function closeRoom() {
    if (state.guestWs && !state.guestWs.closed) {
      state.guestWs.sendJson({ type: 'lan_room_closed' });
      state.guestWs.close(1000, 'Room closed');
    }
    if (state.hostWs && !state.hostWs.closed) {
      state.hostWs.close(1000, 'Room closed');
    }
    state.active = false;
    state.roomCode = '';
    state.hostWs = null;
    state.guestWs = null;
    state.status = 'idle';
  }

  function handleUpgrade(req, socket, head) {
    const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
    if (reqUrl.pathname !== '/ws/lan') return false;

    const ws = acceptWebSocket(req, socket, head);
    if (!ws) return true;

    const role = reqUrl.searchParams.get('role') === 'host' ? 'host' : 'guest';
    const reqRoom = (reqUrl.searchParams.get('room') || '').trim().toUpperCase();

    if (!state.active) {
      ws.sendJson({ type: 'lan_error', message: '当前没有开启中的局域网房间' });
      ws.close(1008, 'No active room');
      return true;
    }

    if (reqRoom && reqRoom !== state.roomCode) {
      ws.sendJson({ type: 'lan_error', message: '房间号不匹配或已过期' });
      ws.close(1008, 'Room mismatch');
      return true;
    }

    if (role === 'host') {
      if (state.hostWs && !state.hostWs.closed) {
        state.hostWs.close(1000, 'Replaced by new host connection');
      }
      state.hostWs = ws;
      ws.sendJson({ type: 'lan_host_ready', ...getStatus() });
      if (state.guestWs && !state.guestWs.closed) {
        ws.sendJson({ type: 'peer_joined', ip: state.guestWs.remoteAddress });
      }

      ws.onMessage((text) => {
        if (text.includes('"lan_start"')) {
          state.status = 'playing';
        }
        if (state.guestWs && !state.guestWs.closed) {
          state.guestWs.sendText(text);
        }
      });

      ws.onClose(() => {
        if (state.hostWs !== ws) return;
        state.hostWs = null;
        if (state.guestWs && !state.guestWs.closed) {
          state.guestWs.sendJson({ type: 'host_left' });
          state.guestWs.close(1000, 'Host left');
          state.guestWs = null;
        }
        if (state.active) state.status = 'waiting';
      });
      return true;
    }

    // Guest connection
    if (state.guestWs && !state.guestWs.closed) {
      ws.sendJson({ type: 'lan_error', message: '房间已满，正在对战中' });
      ws.close(1008, 'Room full');
      return true;
    }

    state.guestWs = ws;
    ws.sendJson({
      type: 'lan_welcome',
      roomCode: state.roomCode,
      hostName: state.config.hostName,
      config: state.config,
    });
    if (state.hostWs && !state.hostWs.closed) {
      state.hostWs.sendJson({ type: 'peer_joined', ip: ws.remoteAddress });
    }

    ws.onMessage((text) => {
      if (text.includes('"lan_ping"')) {
        try {
          const msg = JSON.parse(text);
          if (msg && msg.type === 'lan_ping') {
            ws.sendJson({ type: 'lan_pong', t: msg.t });
            return;
          }
        } catch {
          // Relay normally
        }
      }
      if (state.hostWs && !state.hostWs.closed) {
        state.hostWs.sendText(text);
      }
    });

    ws.onClose(() => {
      if (state.guestWs !== ws) return;
      state.guestWs = null;
      if (state.active) state.status = 'waiting';
      if (state.hostWs && !state.hostWs.closed) {
        state.hostWs.sendJson({ type: 'peer_left' });
      }
    });

    return true;
  }

  async function handleApiRequest(req, res, opts = {}) {
    const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
    if (reqUrl.pathname === '/api/lan/status' && req.method === 'GET') {
      sendJson(res, 200, getStatus());
      return true;
    }
    if (reqUrl.pathname === '/api/lan/addresses' && req.method === 'GET') {
      sendJson(res, 200, { addresses: getLanAddresses() });
      return true;
    }
    if (opts.allowHttpControl && reqUrl.pathname === '/api/lan/host' && req.method === 'POST') {
      if (!isLoopbackAddress(req.socket?.remoteAddress)) {
        sendJson(res, 403, { ok: false, error: '仅允许本机创建房间' });
        return true;
      }
      try {
        const body = await readJsonBody(req);
        const status = openRoom(body);
        const addresses = getLanAddresses();
        const port = Number(opts.port) || 5173;
        const urls =
          addresses.length > 0
            ? addresses.map((a) => `http://${a.address}:${port}`)
            : [`http://127.0.0.1:${port}`];
        sendJson(res, 200, {
          ok: true,
          ...status,
          port,
          addresses,
          urls,
          primaryUrl: urls[0],
        });
      } catch (err) {
        sendJson(res, 400, { ok: false, error: String(err?.message || err) });
      }
      return true;
    }
    if (opts.allowHttpControl && reqUrl.pathname === '/api/lan/stop' && req.method === 'POST') {
      if (!isLoopbackAddress(req.socket?.remoteAddress)) {
        sendJson(res, 403, { ok: false, error: '仅允许本机关闭房间' });
        return true;
      }
      closeRoom();
      sendJson(res, 200, { ok: true });
      return true;
    }
    return false;
  }

  return {
    openRoom,
    closeRoom,
    getStatus,
    handleUpgrade,
    handleApiRequest,
  };
}

function createLanServer({ distDir }) {
  const hub = createLanRoomHub();
  let server = null;
  let boundPort = 0;

  function serveStatic(req, res) {
    try {
      const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
      let reqPath = decodeURIComponent(reqUrl.pathname || '/');
      if (reqPath === '/' || reqPath === '') reqPath = '/index.html';

      const safeRel = path
        .normalize(reqPath)
        .replace(/^(\.\.[/\\])+/, '')
        .replace(/^[/\\]+/, '');
      let filePath = path.join(distDir, safeRel);
      const resolvedDist = path.resolve(distDir);
      const resolvedFile = path.resolve(filePath);
      if (
        !resolvedFile.startsWith(resolvedDist) ||
        !fs.existsSync(resolvedFile) ||
        fs.statSync(resolvedFile).isDirectory()
      ) {
        filePath = path.join(resolvedDist, 'index.html');
      } else {
        filePath = resolvedFile;
      }

      const ext = path.extname(filePath).toLowerCase();
      const mime = MIME_TYPES[ext] || 'application/octet-stream';
      const data = fs.readFileSync(filePath);
      res.writeHead(200, {
        'Content-Type': mime,
        'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=3600',
      });
      res.end(data);
    } catch (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end(`Not found: ${String(err)}`);
    }
  }

  function listenOnPort(srv, port) {
    return new Promise((resolve, reject) => {
      const onError = (err) => {
        srv.off('listening', onListening);
        reject(err);
      };
      const onListening = () => {
        srv.off('error', onError);
        resolve(srv.address().port);
      };
      srv.once('error', onError);
      srv.once('listening', onListening);
      srv.listen(port, '0.0.0.0');
    });
  }

  function buildInfo() {
    const status = hub.getStatus();
    const addresses = getLanAddresses();
    const urls =
      boundPort > 0
        ? addresses.length > 0
          ? addresses.map((a) => `http://${a.address}:${boundPort}`)
          : [`http://127.0.0.1:${boundPort}`]
        : [];
    const primaryUrl = urls[0] || '';
    const wsUrl =
      boundPort > 0 && status.roomCode
        ? `ws://127.0.0.1:${boundPort}/ws/lan?role=host&room=${status.roomCode}`
        : '';
    return {
      ok: status.active && boundPort > 0,
      ...status,
      port: boundPort,
      addresses,
      urls,
      primaryUrl,
      wsUrl,
    };
  }

  async function start(rawConfig = {}) {
    const requestedPort =
      rawConfig.port === 0
        ? 0
        : Math.max(1024, Math.min(65535, Number(rawConfig.port) || 8765));

    if (!server) {
      server = http.createServer(async (req, res) => {
        const handled = await hub.handleApiRequest(req, res, {
          allowHttpControl: false,
          port: boundPort,
        });
        if (!handled) serveStatic(req, res);
      });
      server.on('upgrade', (req, socket, head) => {
        const handled = hub.handleUpgrade(req, socket, head);
        if (!handled) socket.destroy();
      });

      let lastErr = null;
      const maxAttempts = requestedPort === 0 ? 1 : 20;
      for (let i = 0; i < maxAttempts; i++) {
        try {
          boundPort = await listenOnPort(server, requestedPort === 0 ? 0 : requestedPort + i);
          lastErr = null;
          break;
        } catch (err) {
          lastErr = err;
          if (err && err.code === 'EADDRINUSE' && requestedPort !== 0) continue;
          break;
        }
      }
      if (lastErr) {
        server = null;
        boundPort = 0;
        return {
          ok: false,
          error: `端口 ${requestedPort} 启动失败：${lastErr.message || String(lastErr)}`,
        };
      }
    }

    hub.openRoom(rawConfig);
    return buildInfo();
  }

  async function stop() {
    hub.closeRoom();
    if (!server) return { ok: true };
    const srv = server;
    server = null;
    boundPort = 0;
    await new Promise((resolve) => {
      srv.close(() => resolve());
      if (typeof srv.closeAllConnections === 'function') {
        srv.closeAllConnections();
      }
    });
    return { ok: true };
  }

  function getInfo() {
    return buildInfo();
  }

  return {
    start,
    stop,
    getInfo,
  };
}

module.exports = {
  createLanServer,
  createLanRoomHub,
  getLanAddresses,
  acceptWebSocket,
};
