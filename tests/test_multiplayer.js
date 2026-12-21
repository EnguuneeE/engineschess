import assert from 'node:assert/strict';
import { MultiplayerClient, generateRoomCode, normalizeRoomInput } from '../public/js/multiplayer.js';

// 1. Unit tests for room code generation & URL parsing
const code = generateRoomCode();
assert.match(code, /^EC-[A-Z0-9]{6}$/);
assert.deepEqual(normalizeRoomInput(`https://enguuneee.github.io/engineschess/?room=${code}`), { roomCode: code, brokerIdx: 0 });
assert.deepEqual(normalizeRoomInput(`https://enguuneee.github.io/engineschess/?room=${code}&b=1`), { roomCode: code, brokerIdx: 1 });
assert.deepEqual(normalizeRoomInput(code.slice(3)), { roomCode: code, brokerIdx: 0 });
assert.equal(normalizeRoomInput('invalid!'), null);
console.log('Unit tests passed for room code & invite URL parsing.');

if (process.argv.includes('--live')) {
  const t0 = Date.now();
  let hostGotJoin = false;
  let guestGotStart = false;
  let hostGotMove = null;
  let guestGotMove = null;

  let resolveDone;
  const donePromise = new Promise((r) => { resolveDone = r; });

  const host = new MultiplayerClient({
    onMessage: (msg) => {
      if (msg.t === 'join') {
        hostGotJoin = true;
        host.clearOffer();
        host.send({ t: 'start', hostName: 'Alice', guestName: msg.guestName, hostColor: 0 });
      } else if (msg.t === 'move') {
        hostGotMove = msg.uci;
        if (guestGotMove && hostGotMove) resolveDone();
      }
    },
  });

  const guest = new MultiplayerClient({
    onMessage: (msg) => {
      if (msg.t === 'start') {
        guestGotStart = true;
        host.send({ t: 'move', uci: 'e2e4', ply: 1 });
      } else if (msg.t === 'move') {
        guestGotMove = msg.uci;
        guest.send({ t: 'move', uci: 'e7e5', ply: 2 });
      }
    },
  });

  const roomInfo = await host.hostRoom({
    offerPayload: { hostName: 'Alice', hostColor: 0, timeBaseSec: 180, timeIncSec: 2 },
  });
  console.log(`Host created room ${roomInfo.roomCode} on broker #${roomInfo.brokerIdx} in ${Date.now() - t0}ms`);

  await guest.joinRoom({ roomCode: roomInfo.roomCode, brokerIdx: roomInfo.brokerIdx, guestName: 'Bob' });

  await Promise.race([
    donePromise,
    new Promise((_, rej) => setTimeout(() => rej(new Error('Live handshake timed out')), 8000)),
  ]);

  if (process.argv.includes('--wss')) {
    assert.equal(host.connected, true, 'Host must be connected to live WSS broker');
    assert.equal(guest.connected, true, 'Guest must be connected to live WSS broker');
  }
  assert.equal(hostGotJoin, true);
  assert.equal(guestGotStart, true);
  assert.equal(guestGotMove, 'e2e4');
  assert.equal(hostGotMove, 'e7e5');

  host.disconnect(true);
  guest.disconnect(true);
  console.log(`LIVE 2-CLIENT MULTIPLAYER HANDSHAKE & MOVE SYNC PASSED in ${Date.now() - t0}ms!`);
  process.exit(0);
}
