// Zero-dependency real-time multiplayer transport for EnginesChess
// Works 100% natively on static GitHub Pages (HTTPS) AND localhost via MQTT 3.1.1 over WSS
// with automatic dual-broker failover + BroadcastChannel local same-browser mirror.

const BROKERS = [
  'wss://broker.emqx.io:8084/mqtt',
  'wss://broker.hivemq.com:8884/mqtt',
];

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function encodeVarInt(num) {
  const out = [];
  let x = num;
  do {
    let byte = x % 128;
    x = Math.floor(x / 128);
    if (x > 0) byte |= 0x80;
    out.push(byte);
  } while (x > 0);
  return out;
}

function encodeUtf8(str) {
  const bytes = encoder.encode(str);
  const out = new Uint8Array(2 + bytes.length);
  out[0] = (bytes.length >> 8) & 0xff;
  out[1] = bytes.length & 0xff;
  out.set(bytes, 2);
  return out;
}

function concatBytes(parts) {
  let total = 0;
  for (const p of parts) total += p.length;
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.length;
  }
  return out;
}

function buildConnectPacket(clientId, willTopic = null, willPayload = null, keepAliveSec = 25) {
  const protoName = encodeUtf8('MQTT');
  const protoLevel = new Uint8Array([4]); // 3.1.1
  const hasWill = Boolean(willTopic && willPayload !== null);
  const flags = new Uint8Array([hasWill ? 0x06 : 0x02]); // CleanSession=1 (+ WillFlag=1, QoS=0)
  const keepAlive = new Uint8Array([(keepAliveSec >> 8) & 0xff, keepAliveSec & 0xff]);

  const payloadParts = [encodeUtf8(clientId)];
  if (hasWill) {
    payloadParts.push(encodeUtf8(willTopic));
    payloadParts.push(encodeUtf8(willPayload));
  }

  const body = concatBytes([protoName, protoLevel, flags, keepAlive, ...payloadParts]);
  const remLen = new Uint8Array(encodeVarInt(body.length));
  return concatBytes([new Uint8Array([0x10]), remLen, body]);
}

function buildSubscribePacket(packetId, topics) {
  const pid = new Uint8Array([(packetId >> 8) & 0xff, packetId & 0xff]);
  const parts = [pid];
  for (const t of topics) {
    parts.push(encodeUtf8(t));
    parts.push(new Uint8Array([0x00])); // QoS 0
  }
  const body = concatBytes(parts);
  const remLen = new Uint8Array(encodeVarInt(body.length));
  return concatBytes([new Uint8Array([0x82]), remLen, body]);
}

function buildPublishPacket(topic, payloadStr, retain = false) {
  const topicBytes = encodeUtf8(topic);
  const payloadBytes = encoder.encode(payloadStr);
  const body = concatBytes([topicBytes, payloadBytes]);
  const remLen = new Uint8Array(encodeVarInt(body.length));
  const headerByte = retain ? 0x31 : 0x30; // QoS 0, optional retain
  return concatBytes([new Uint8Array([headerByte]), remLen, body]);
}

class MiniMqttClient {
  constructor(url, { clientId, willTopic, willPayload, onMessage, onClose }) {
    this.url = url;
    this.clientId = clientId;
    this.willTopic = willTopic;
    this.willPayload = willPayload;
    this.onMessage = onMessage;
    this.onClose = onClose;
    this.ws = null;
    this.buf = new Uint8Array(0);
    this.packetId = 1;
    this.pingTimer = null;
    this.closed = false;
    this.connected = false;
  }

  connect(timeoutMs = 7000) {
    return new Promise((resolve, reject) => {
      let settled = false;
      const done = (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (err) reject(err);
        else resolve();
      };

      const timer = setTimeout(() => {
        this.close(false);
        done(new Error('Relay connection timeout'));
      }, timeoutMs);

      try {
        this.ws = new WebSocket(this.url, 'mqtt');
        this.ws.binaryType = 'arraybuffer';
      } catch (err) {
        done(err);
        return;
      }

      this.ws.onopen = () => {
        try {
          const pkt = buildConnectPacket(this.clientId, this.willTopic, this.willPayload, 25);
          this.ws.send(pkt);
        } catch (err) {
          done(err);
        }
      };

      this.ws.onerror = () => {
        if (!settled) done(new Error('WebSocket error'));
      };

      this.ws.onclose = () => {
        clearInterval(this.pingTimer);
        this.pingTimer = null;
        const wasConnected = this.connected;
        this.connected = false;
        if (!settled) {
          done(new Error('Relay closed before CONNACK'));
        } else if (!this.closed && wasConnected && this.onClose) {
          this.onClose();
        }
      };

      this.ws.onmessage = (ev) => {
        const chunk = ev.data instanceof ArrayBuffer
          ? new Uint8Array(ev.data)
          : new Uint8Array(0);
        if (chunk.length === 0) return;

        // Append chunk to buffer
        const merged = new Uint8Array(this.buf.length + chunk.length);
        merged.set(this.buf, 0);
        merged.set(chunk, this.buf.length);
        this.buf = merged;

        this._drainBuffer(done);
      };
    });
  }

  _drainBuffer(onConnAck) {
    while (this.buf.length >= 2) {
      const byte0 = this.buf[0];
      const pktType = byte0 >> 4;

      // Decode variable-byte Remaining Length
      let multiplier = 1;
      let remLen = 0;
      let idx = 1;
      let complete = false;
      while (idx < this.buf.length && idx <= 4) {
        const encodedByte = this.buf[idx++];
        remLen += (encodedByte & 127) * multiplier;
        multiplier *= 128;
        if ((encodedByte & 128) === 0) {
          complete = true;
          break;
        }
      }
      if (!complete) return;

      const totalLen = idx + remLen;
      if (this.buf.length < totalLen) return;

      const body = this.buf.subarray(idx, totalLen);
      this.buf = this.buf.subarray(totalLen);

      if (pktType === 2) {
        // CONNACK
        const rc = body[1];
        if (rc === 0) {
          this.connected = true;
          this.pingTimer = setInterval(() => {
            if (this.ws && this.ws.readyState === WebSocket.OPEN) {
              this.ws.send(new Uint8Array([0xc0, 0x00])); // PINGREQ
            }
          }, 18000);
          if (onConnAck) onConnAck(null);
        } else {
          if (onConnAck) onConnAck(new Error(`MQTT CONNACK error code ${rc}`));
        }
      } else if (pktType === 3) {
        // PUBLISH
        const qos = (byte0 >> 1) & 3;
        const topicLen = (body[0] << 8) | body[1];
        const topic = decoder.decode(body.subarray(2, 2 + topicLen));
        let payloadStart = 2 + topicLen;
        if (qos > 0) payloadStart += 2; // skip packet id
        const payload = decoder.decode(body.subarray(payloadStart));
        if (this.onMessage) this.onMessage(topic, payload);
      }
      // SUBACK (9), PINGRESP (13), etc. need no action
    }
  }

  subscribe(topics) {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    const pid = this.packetId = (this.packetId % 65535) + 1;
    this.ws.send(buildSubscribePacket(pid, topics));
  }

  publish(topic, payloadStr, retain = false) {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    this.ws.send(buildPublishPacket(topic, payloadStr, retain));
  }

  close(sendDisconnect = true) {
    this.closed = true;
    clearInterval(this.pingTimer);
    this.pingTimer = null;
    if (this.ws) {
      try {
        if (sendDisconnect && this.ws.readyState === WebSocket.OPEN) {
          this.ws.send(new Uint8Array([0xe0, 0x00])); // DISCONNECT
        }
        this.ws.close();
      } catch {
        // ignore
      }
      this.ws = null;
    }
    this.connected = false;
  }
}

export function generateRoomCode() {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code = '';
  const arr = new Uint8Array(6);
  if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
    crypto.getRandomValues(arr);
  } else {
    for (let i = 0; i < arr.length; i++) arr[i] = Math.floor(Math.random() * 256);
  }
  for (let i = 0; i < 6; i++) {
    code += alphabet[arr[i] % alphabet.length];
  }
  return `EC-${code}`;
}

export function normalizeRoomInput(raw) {
  if (!raw) return null;
  const trimmed = String(raw).trim();
  if (!trimmed) return null;
  let brokerIdx = 0;
  let code = trimmed;

  // Extract from full URL if pasted (e.g. https://.../engineschess/?room=EC-ABC123&b=1)
  try {
    if (trimmed.includes('://') || trimmed.includes('?room=')) {
      const url = new URL(trimmed.startsWith('http') ? trimmed : `https://example.com/${trimmed.replace(/^\/+/, '')}`);
      const r = url.searchParams.get('room');
      const b = url.searchParams.get('b');
      if (r) code = r;
      if (b !== null) brokerIdx = Number(b) || 0;
    }
  } catch {
    // ignore URL parse failure
  }

  code = code.toUpperCase().replace(/[^A-Z0-9-]/g, '');
  if (!code.startsWith('EC-') && code.length === 6) {
    code = `EC-${code}`;
  }
  if (!/^EC-[A-Z0-9]{4,12}$/.test(code)) return null;
  return { roomCode: code, brokerIdx };
}

export class MultiplayerClient {
  constructor(handlers = {}) {
    this.handlers = handlers;
    this.clientId = `ec_${Math.random().toString(36).slice(2, 10)}_${Date.now().toString(36)}`;
    this.roomCode = null;
    this.brokerIdx = 0;
    this.role = null; // 'host' | 'guest'
    this.mqtt = null;
    this.bc = null; // BroadcastChannel fallback / local tab mirror
    this.seenMsgIds = new Set();
    this.msgSeq = 0;
    this.connected = false;
  }

  _offerTopic() {
    return `engineschess/v1/${this.roomCode}/offer`;
  }

  _msgTopic() {
    return `engineschess/v1/${this.roomCode}/msg`;
  }

  async _connectBroker(preferredIdx = 0) {
    const order = [preferredIdx];
    for (let i = 0; i < BROKERS.length; i++) {
      if (i !== preferredIdx) order.push(i);
    }

    const willPayload = JSON.stringify({
      t: 'leave',
      from: this.clientId,
      mid: `lwt_${this.clientId}`,
    });

    let lastErr = null;
    for (const idx of order) {
      const url = BROKERS[idx];
      const client = new MiniMqttClient(url, {
        clientId: this.clientId,
        willTopic: this._msgTopic(),
        willPayload,
        onMessage: (topic, payload) => this._handleIncomingRaw(topic, payload),
        onClose: () => {
          this.connected = false;
          if (this.handlers.onDisconnect) this.handlers.onDisconnect();
        },
      });
      try {
        await client.connect(7000);
        this.mqtt = client;
        this.brokerIdx = idx;
        this.connected = true;
        return true;
      } catch (err) {
        lastErr = err;
      }
    }
    throw lastErr || new Error('Could not connect to multiplayer relay');
  }

  _setupBroadcastChannel() {
    if (typeof BroadcastChannel === 'undefined') return;
    try {
      this.bc = new BroadcastChannel(`engineschess_room_${this.roomCode}`);
      this.bc.onmessage = (ev) => {
        if (ev.data && ev.data.topic && ev.data.payload) {
          this._handleIncomingRaw(ev.data.topic, ev.data.payload);
        }
      };
    } catch {
      this.bc = null;
    }
  }

  _handleIncomingRaw(topic, payload) {
    if (!payload) return;
    let msg;
    try {
      msg = JSON.parse(payload);
    } catch {
      return;
    }
    if (!msg || msg.from === this.clientId) return;
    if (msg.mid) {
      if (this.seenMsgIds.has(msg.mid)) return;
      this.seenMsgIds.add(msg.mid);
      if (this.seenMsgIds.size > 400) {
        const first = this.seenMsgIds.values().next().value;
        this.seenMsgIds.delete(first);
      }
    }
    if (topic === this._offerTopic()) {
      if (this.handlers.onOffer) this.handlers.onOffer(msg);
    } else if (topic === this._msgTopic()) {
      if (this.handlers.onMessage) this.handlers.onMessage(msg);
    }
  }

  async hostRoom({ roomCode = generateRoomCode(), offerPayload }) {
    this.disconnect(false);
    this.roomCode = roomCode;
    this.role = 'host';
    this.seenMsgIds.clear();
    this._setupBroadcastChannel();

    try {
      await this._connectBroker(0);
      this.mqtt.subscribe([this._msgTopic()]);
      // Publish retained room offer so guest gets game settings even if joining minutes later
      this.publishOffer(offerPayload);
    } catch (err) {
      // If offline locally, BroadcastChannel still allows same-browser 2-tab testing
      if (!this.bc) throw err;
    }

    return { roomCode: this.roomCode, brokerIdx: this.brokerIdx };
  }

  async joinRoom({ roomCode, brokerIdx = 0, guestName = 'Friend' }) {
    this.disconnect(false);
    this.roomCode = roomCode;
    this.role = 'guest';
    this.brokerIdx = brokerIdx;
    this.seenMsgIds.clear();
    this._setupBroadcastChannel();

    try {
      await this._connectBroker(brokerIdx);
      this.mqtt.subscribe([this._offerTopic(), this._msgTopic()]);
    } catch (err) {
      if (!this.bc) throw err;
    }

    // Small tick for SUBACK, then announce join
    setTimeout(() => {
      if (this.roomCode === roomCode) {
        this.send({ t: 'join', guestName });
      }
    }, 180);

    return { roomCode: this.roomCode, brokerIdx: this.brokerIdx };
  }

  publishOffer(offerPayload) {
    if (!this.roomCode) return;
    const msg = {
      ...offerPayload,
      t: 'offer',
      from: this.clientId,
      mid: `offer_${this.clientId}_${++this.msgSeq}`,
    };
    const raw = JSON.stringify(msg);
    if (this.mqtt && this.mqtt.connected) {
      this.mqtt.publish(this._offerTopic(), raw, true);
    }
    if (this.bc) {
      this.bc.postMessage({ topic: this._offerTopic(), payload: raw });
    }
  }

  clearOffer() {
    if (this.mqtt && this.mqtt.connected && this.roomCode) {
      this.mqtt.publish(this._offerTopic(), '', true);
    }
  }

  send(payload) {
    if (!this.roomCode) return;
    const msg = {
      ...payload,
      from: this.clientId,
      mid: `${this.clientId}_${++this.msgSeq}_${Math.random().toString(36).slice(2, 6)}`,
    };
    const raw = JSON.stringify(msg);
    if (this.mqtt && this.mqtt.connected) {
      this.mqtt.publish(this._msgTopic(), raw, false);
    }
    if (this.bc) {
      this.bc.postMessage({ topic: this._msgTopic(), payload: raw });
    }
  }

  disconnect(notifyPeer = true) {
    if (notifyPeer && this.roomCode) {
      this.send({ t: 'leave' });
      if (this.role === 'host') this.clearOffer();
    }
    if (this.mqtt) {
      this.mqtt.close(true);
      this.mqtt = null;
    }
    if (this.bc) {
      try { this.bc.close(); } catch { /* ignore */ }
      this.bc = null;
    }
    this.connected = false;
    this.roomCode = null;
    this.role = null;
    this.seenMsgIds.clear();
  }
}
