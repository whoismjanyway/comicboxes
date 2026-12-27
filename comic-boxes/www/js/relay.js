// Pairing two devices with a short code like "K7P 4QX".
//
// Browsers can't find each other on a Wi-Fi network by themselves, so the two devices meet for a
// moment on free public message brokers (MQTT) to swap their connection details (about 1 KB each
// way). Those details are encrypted with a key made from the code, and the place they're posted is
// also made from the code, so the brokers only ever see scrambled text, and they don't keep it.
// The comics themselves never go through them: they go straight between the devices over Wi-Fi
// (see transfer.js).
//
// Every broker in the list is used at the same time, so pairing works while any one of them does.
// (Until version 2.9 this used ntfy.sh, which now refuses messages sent from other websites.)
//
// If none can be reached (no internet on the Wi-Fi), the screens fall back to scanning QR codes
// both ways, which needs no internet at all.
//
// To use your own MQTT broker instead, set localStorage 'cb.relay' to its wss:// address.
import { tr } from './i18n.js';

const BROKERS = ['wss://broker.emqx.io:8084/mqtt', 'wss://broker.hivemq.com:8884/mqtt'];
const ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ'; // no 0/O, 1/I/L: easy to read and type
const CODE_LENGTH = 6;
const CONNECT_TIME = 10000;
const ANSWER_TIME = 15000; // how long to keep asking the other device
const RETRY = 2000;

function brokers() {
  try {
    const own = localStorage.getItem('cb.relay');
    if (own && /^wss?:/.test(own)) return [own];
  } catch { /* storage is off */ }
  return BROKERS;
}

export function newCode() {
  let out = '';
  while (out.length < CODE_LENGTH) {
    const [b] = crypto.getRandomValues(new Uint8Array(1));
    if (b < 248) out += ALPHABET[b % ALPHABET.length]; // 248 = 8 × 31: no bias
  }
  return out;
}

// Normalises what someone typed. Returns null if it can't be a code.
export function cleanCode(text) {
  const c = String(text || '').toUpperCase().replace(/[\s-]/g, '');
  if (c.length !== CODE_LENGTH || [...c].some((ch) => !ALPHABET.includes(ch))) return null;
  return c;
}

export const showCode = (c) => `${c.slice(0, 3)} ${c.slice(3)}`;

const enc = new TextEncoder();
const b64 = (bytes) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64 = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (ch) => ch.charCodeAt(0));

// The topic and encryption key for a code. Slow on purpose, so codes can't be tried quickly.
const derived = new Map();
async function secrets(code) {
  if (!derived.has(code)) {
    derived.set(code, (async () => {
      const base = await crypto.subtle.importKey('raw', enc.encode(code), 'PBKDF2', false, ['deriveBits']);
      const bits = new Uint8Array(await crypto.subtle.deriveBits(
        { name: 'PBKDF2', hash: 'SHA-256', salt: enc.encode('comic-boxes-pairing-1'), iterations: 200000 }, base, 512));
      const topic = `cbx${[...bits.slice(0, 12)].map((b) => b.toString(16).padStart(2, '0')).join('')}`;
      const key = await crypto.subtle.importKey('raw', bits.slice(32, 64), 'AES-GCM', false, ['encrypt', 'decrypt']);
      return { topic, key };
    })());
  }
  return derived.get(code);
}

async function seal(key, obj) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, enc.encode(JSON.stringify(obj))));
  return `${b64(iv)}.${b64(ct)}`;
}

async function unseal(key, text) {
  try {
    const [iv, ct] = String(text).split('.');
    const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(iv) }, key, unb64(ct));
    return JSON.parse(new TextDecoder().decode(plain));
  } catch { return null; }
}

// Calls send() every couple of seconds until done() is true or it has taken too long.
async function repeat(send, done) {
  for (let t = 0; t < ANSWER_TIME && !done(); t += 200) {
    if (t % RETRY === 0) await send();
    await new Promise((r) => setTimeout(r, 200));
  }
}

// ---------- the smallest part of MQTT 3.1.1 that pairing needs ----------
const text = (s) => { const b = enc.encode(s); return [b.length >> 8, b.length & 255, ...b]; };
function packet(type, body) {
  const size = [];
  let n = body.length;
  do { size.push((n % 128) | (n > 127 ? 128 : 0)); n = Math.floor(n / 128); } while (n);
  return new Uint8Array([type, ...size, ...body]);
}

// Takes whole packets off the front of `buf`, calling onPacket(type, body). Returns what's left.
function unpack(buf, onPacket) {
  for (;;) {
    let size = 0;
    let at = 1;
    for (;; at++) {
      if (at >= buf.length) return buf;
      if (at > 4) throw new Error('bad packet');
      size += (buf[at] & 127) * 128 ** (at - 1);
      if (!(buf[at] & 128)) break;
    }
    const end = at + 1 + size;
    if (buf.length < end) return buf;
    onPacket(buf[0] >> 4, buf.subarray(at + 1, end));
    buf = buf.slice(end);
  }
}

// One connection to one broker, listening to one topic. `ready` settles when it's listening.
function connect(url, topic, onMessage, onClose) {
  const ws = new WebSocket(url, 'mqtt');
  ws.binaryType = 'arraybuffer';
  let ping;
  let timer;
  const ready = new Promise((resolve, reject) => {
    timer = setTimeout(() => { reject(new Error('timeout')); ws.close(); }, CONNECT_TIME);
    ws.onopen = () => ws.send(packet(0x10, [...text('MQTT'), 4, 2, 0, 60, ...text(`cbx${crypto.getRandomValues(new Uint32Array(2)).join('')}`.slice(0, 23))]));
    ws.onclose = () => { clearTimeout(timer); clearInterval(ping); reject(new Error('closed')); onClose?.(); };
    let buf = new Uint8Array(0);
    ws.onmessage = (e) => {
      const more = new Uint8Array(e.data);
      const all = new Uint8Array(buf.length + more.length);
      all.set(buf);
      all.set(more, buf.length);
      try {
        buf = unpack(all, (type, body) => {
          if (type === 2) { // connected, or refused
            if (body[1] !== 0) { ws.close(); return; }
            ws.send(packet(0x82, [0, 1, ...text(topic), 0]));
          } else if (type === 9) { // listening, or refused
            if (body[2] > 2) { ws.close(); return; }
            clearTimeout(timer);
            ping = setInterval(() => ws.send(packet(0xc0, [])), 30000);
            resolve();
          } else if (type === 3) {
            onMessage(new TextDecoder().decode(body.subarray(2 + body[0] * 256 + body[1])));
          }
        });
      } catch { ws.close(); }
    };
  });
  ready.catch(() => {}); // whoever needs it waits for it; the rest may ignore it
  return {
    ready,
    send(to, message) { if (ws.readyState === WebSocket.OPEN) ws.send(packet(0x30, [...text(to), ...enc.encode(message)])); },
    close() { ws.close(); },
  };
}

// Listens on every broker and reconnects any that drop. Rejects if none can be reached.
// onMessage gets each opened message; send(obj) goes out on every broker that's connected.
async function meet(code, listenTo, sendTo, onMessage) {
  const { topic, key } = await secrets(code);
  const lines = new Map();
  let closed = false;
  const open = (url) => {
    const line = connect(url, `${topic}/${listenTo}`, async (sealed) => {
      const m = await unseal(key, sealed);
      if (m && !closed) onMessage(m);
    }, () => { if (!closed) setTimeout(() => { if (!closed) open(url); }, 3000); });
    lines.set(url, line);
    return line.ready;
  };
  const close = () => { closed = true; for (const l of lines.values()) l.close(); };
  try { await Promise.any(brokers().map(open)); } catch (e) { close(); throw e; }
  return {
    close,
    async send(obj) {
      const sealed = await seal(key, obj);
      for (const l of lines.values()) l.send(`${topic}/${sendTo}`, sealed);
    },
  };
}

// ---------- the two sides ----------
// Nothing is left waiting on the brokers. The receiver asks until the sender, which is listening
// while its code is on screen, gives its details; then it answers until the sender says it got it.

// Sender: waits under the code for the other device. Returns { stop }, or throws if no broker can
// be reached. onAnswer(details) is called once.
export async function offer(code, details, onAnswer) {
  let answered = false;
  let line = null;
  line = await meet(code, 'sender', 'receiver', (m) => {
    if (m.kind === 'ask' && !answered) line?.send({ kind: 'offer', details });
    if (m.kind !== 'answer' || typeof m.details !== 'string') return;
    line?.send({ kind: 'got' });
    if (answered) return;
    answered = true;
    onAnswer(m.details);
  });
  // Once answered, stay a little longer in case the other device missed the "got".
  return { stop: () => (answered ? setTimeout(line.close, 6000) : line.close()) };
}

// Receiver: gets the sender's details for a typed code. Throws a friendly error if there are none.
export async function fetchOffer(code) {
  let details = null;
  let line;
  try {
    line = await meet(code, 'receiver', 'sender', (m) => { if (m.kind === 'offer' && typeof m.details === 'string') details = m.details; });
  } catch {
    throw new Error(tr('Couldn\'t reach the internet to look up that code. If this Wi-Fi has no internet, scan the QR code on the other device instead.'));
  }
  try {
    await repeat(() => line.send({ kind: 'ask' }), () => details);
  } finally { line.close(); }
  if (!details) throw new Error(tr('No device is waiting with that code. Check the code, and that the other device still shows it.'));
  return details;
}

// Receiver: sends its reply. Throws if it couldn't be delivered.
export async function answer(code, details) {
  let got = false;
  const line = await meet(code, 'receiver', 'sender', (m) => { if (m.kind === 'got') got = true; });
  try {
    await repeat(() => line.send({ kind: 'answer', details }), () => got);
  } finally { line.close(); }
  if (!got) throw new Error('no reply');
}
