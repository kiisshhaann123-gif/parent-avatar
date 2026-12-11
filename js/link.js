// Link between the Stage (TV) and the Controller (phone / iPad / laptop).
// Two routes, used together so it works on any network:
//  1. Direct (WebRTC via PeerJS) – fastest, but some Wi-Fi / mobile networks block it.
//  2. Relay (MQTT over secure WebSocket) – always passes through, slightly more delay.
// The controller sends on the direct route when it is open, otherwise on the relay.
// Globals from classic scripts: Peer (lib/peer/peerjs.min.js), mqtt (lib/mqtt/mqtt.min.js)

export const PREFIX = 'funlingo-parent-avatar-';
const TOPIC = (code) => `funlingo/teach-with-me/v1/${code}`;
const BROKERS = ['wss://broker.emqx.io:8084/mqtt', 'wss://broker.hivemq.com:8884/mqtt'];
const ICE = { iceServers: [
  { urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] },
  { urls: 'stun:stun.cloudflare.com:3478' },
] };

export function makeCode() { return String(Math.floor(1000 + Math.random() * 9000)); }

function connectRelay(onReady) {
  let i = 0, client = null;
  const tryNext = () => {
    const url = BROKERS[i++ % BROKERS.length];
    client = mqtt.connect(url, { clean: true, connectTimeout: 6000, reconnectPeriod: 3000, keepalive: 30,
      clientId: 'fl_' + Math.random().toString(36).slice(2, 10) });
    let ok = false;
    client.on('connect', () => { ok = true; onReady(client); });
    client.on('error', () => { if (!ok) { client.end(true); tryNext(); } });
    setTimeout(() => { if (!ok) { client.end(true); tryNext(); } }, 7000);
  };
  tryNext();
}

// ---------- Stage side ----------
export function openStage({ onCode, onConnect, onData, onClose }) {
  let code = null, peer = null, relay = null, lastRelay = 0, relayLive = false, direct = 0;
  const started = (c) => {
    if (code) return; code = c; onCode(code);
    connectRelay((client) => {
      relay = client;
      client.subscribe(TOPIC(code) + '/up');
      client.on('message', (_t, buf) => {
        let d; try { d = JSON.parse(buf.toString()); } catch (e) { return; }
        lastRelay = performance.now();
        if (d.t === 'hello') client.publish(TOPIC(code) + '/down', JSON.stringify({ t: 'welcome' }));
        if (!relayLive) { relayLive = true; if (!direct) onConnect('relay'); }
        if (d.t !== 'hello' && d.t !== 'ping') onData(d);
      });
    });
  };
  const startPeer = () => {
    const c = makeCode();
    peer = new Peer(PREFIX + c, { debug: 0, config: ICE });
    peer.on('open', () => started(c));
    peer.on('error', (err) => {
      if (err.type === 'unavailable-id' && !code) { peer.destroy(); startPeer(); }
      else console.warn('[link]', err.type);
    });
    peer.on('disconnected', () => { try { peer.reconnect(); } catch (e) {} });
    peer.on('connection', (conn) => {
      conn.on('open', () => { direct++; onConnect('direct'); });
      conn.on('data', (d) => onData(d));
      conn.on('close', () => { direct = Math.max(0, direct - 1); if (!direct && !relayLive) onClose(); });
      conn.on('error', () => {});
    });
  };
  startPeer();
  // if the PeerJS server can't be reached, still show a code and use the relay
  setTimeout(() => { if (!code) started(makeCode()); }, 5000);
  // relay has no "close" event: treat 6 s of silence as disconnected
  setInterval(() => {
    if (relayLive && performance.now() - lastRelay > 6000) { relayLive = false; if (!direct) onClose(); }
  }, 1000);
}

// ---------- Controller side ----------
export function joinStage(code, { onOpen, onClose, onError }) {
  let conn = null, relay = null, relayOk = false, opened = false, lastRelaySend = 0;
  const open = (how) => { if (!opened) { opened = true; onOpen(how); } };

  // relay route
  connectRelay((client) => {
    relay = client;
    client.subscribe(TOPIC(code) + '/down');
    client.on('message', (_t, buf) => {
      let d; try { d = JSON.parse(buf.toString()); } catch (e) { return; }
      if (d.t === 'welcome') { relayOk = true; open(conn && conn.open ? 'direct' : 'relay'); }
    });
    const hello = setInterval(() => {
      if (relayOk) { clearInterval(hello); return; }
      client.publish(TOPIC(code) + '/up', JSON.stringify({ t: 'hello' }));
    }, 800);
  });

  // direct route
  const peer = new Peer(undefined, { debug: 0, config: ICE });
  peer.on('open', () => {
    conn = peer.connect(PREFIX + code, { serialization: 'json' });
    conn.on('open', () => open('direct'));
    conn.on('close', () => { if (!relayOk) onClose(); });
    conn.on('error', () => {}); // e.g. negotiation-failed: the relay takes over
  });
  peer.on('error', (e) => { if (e.type === 'peer-unavailable' && !relayOk) setTimeout(() => { if (!opened) onError({ type: 'no-screen' }); }, 6000); });

  // keep the relay "alive" on the stage
  setInterval(() => { if (relayOk && !(conn && conn.open)) relay.publish(TOPIC(code) + '/up', JSON.stringify({ t: 'ping' })); }, 2000);
  setTimeout(() => { if (!opened) onError({ type: 'no-screen' }); }, 15000);

  return {
    get open() { return (conn && conn.open) || relayOk; },
    get route() { return conn && conn.open ? 'direct' : relayOk ? 'relay' : 'none'; },
    send(obj) {
      if (conn && conn.open) { try { conn.send(obj); return; } catch (e) {} }
      if (relayOk && relay) {
        const now = performance.now();
        if (obj.t === 'm' && now - lastRelaySend < 50) return; // relay: max 20 motion frames per second
        lastRelaySend = now;
        relay.publish(TOPIC(code) + '/up', JSON.stringify(obj));
      }
    },
  };
}
