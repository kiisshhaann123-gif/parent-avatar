// Shared link between the Stage (TV) and the Controller (phone / iPad / laptop).
// Uses PeerJS (lib/peer/peerjs.min.js, global `Peer`). Only small motion data is sent.

export const PREFIX = 'funlingo-parent-avatar-';

export function makeCode() {
  return String(Math.floor(1000 + Math.random() * 9000));
}

// Stage side: open a peer with a 4-digit code. Retries with a new code if taken.
export function openStage({ onCode, onConnect, onData, onClose }) {
  let peer;
  const start = () => {
    const code = makeCode();
    peer = new Peer(PREFIX + code, { debug: 0 });
    peer.on('open', () => onCode(code));
    peer.on('error', (err) => {
      if (err.type === 'unavailable-id') { peer.destroy(); start(); }
      else console.warn('[link]', err.type, err);
    });
    peer.on('disconnected', () => { try { peer.reconnect(); } catch (e) {} });
    peer.on('connection', (conn) => {
      conn.on('open', () => onConnect(conn));
      conn.on('data', (d) => onData(d, conn));
      conn.on('close', () => onClose(conn));
    });
  };
  start();
  return () => peer;
}

// Controller side: connect to a stage by its code.
export function joinStage(code, { onOpen, onData, onClose, onError }) {
  const peer = new Peer(undefined, { debug: 0 });
  peer.on('open', () => {
    const conn = peer.connect(PREFIX + code, { reliable: false, serialization: 'json' });
    conn.on('open', () => onOpen(conn));
    conn.on('data', (d) => onData && onData(d));
    conn.on('close', () => onClose && onClose());
    conn.on('error', (e) => onError && onError(e));
  });
  peer.on('error', (e) => onError && onError(e));
  return peer;
}
