/* 태블릿 서명부 QR 체크인 서버.
   이름과 서명은 브라우저에서 암호화된 채로만 들어온다. 서버는 풀 열쇠가 없고, 몇 번째 사람이 끝났는지만 안다.
   담당자 기기가 받아 간 서명은 바로 지우고, 마감하거나 12시간이 지나면 방 전체를 지운다. */
import { DurableObject } from 'cloudflare:workers';

const HOUR = 3600e3, LIFE = 12 * HOUR, SLOT = 30e3, TOKEN_LIFE = HOUR / 3;
const MAX_META = 150e3, MAX_SIG = 90e3, MAX_PEOPLE = 1000;
const enc = new TextEncoder();
const b64 = b => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const rand = n => b64(crypto.getRandomValues(new Uint8Array(n)));
const hash = async t => b64(await crypto.subtle.digest('SHA-256', enc.encode(t)));
/* 30초마다 바뀌는 입장 번호. QR을 찍어 멀리 보내도 곧 못 쓰게 됨 */
const ticket = async (key, slot) => (await hash(key + '|' + slot)).slice(0, 12);
const text = (v, max) => typeof v === 'string' && v.length > 0 && v.length <= max;
const indexes = (v, n) => Array.isArray(v) && v.length <= n && v.every(i => Number.isInteger(i) && i >= 0 && i < n);

export default {
  async fetch(req, env) {
    const origin = req.headers.get('Origin') || '', head = { 'Access-Control-Allow-Origin': env.ORIGIN, 'Cache-Control': 'no-store', Vary: 'Origin' };
    const reply = (status, body) => Response.json(body, { status, headers: head });
    if (origin !== env.ORIGIN) return reply(403, { error: 'origin' });
    if (req.method !== 'POST') return reply(405, { error: 'method' });
    const [, id, act, extra] = new URL(req.url).pathname.split('/');
    if (extra !== undefined) return reply(404, { error: 'path' });
    let b;
    try {
      const t = await req.text();
      if (t.length > MAX_META + 5e3) return reply(413, { error: 'size' });
      b = JSON.parse(t);
    } catch { return reply(400, { error: 'json' }); }
    if (!b || typeof b !== 'object') return reply(400, { error: 'json' });
    try {
      if (id === 'new' && act === undefined) {
        const { success } = await env.NEW_ROOM.limit({ key: req.headers.get('CF-Connecting-IP') || 'local' });
        if (!success) return reply(429, { error: 'busy' });
        if (!text(b.meta, MAX_META) || !text(b.secret, 100) || b.secret.length < 20 || !Number.isInteger(b.n) || b.n < 1 || b.n > MAX_PEOPLE || !indexes(b.done, b.n)) return reply(400, { error: 'input' });
        const room = rand(12), [s, r] = await env.ROOM.getByName(room).open(b.meta, await hash(b.secret), b.n, b.done);
        return reply(s, { ...r, id: room });
      }
      if (!/^[\w-]{16}$/.test(id) || !['join', 'send', 'poll', 'close'].includes(act)) return reply(404, { error: 'path' });
      return reply(...await env.ROOM.getByName(id)[act](b));
    } catch (e) { console.error(e); return reply(500, { error: 'server' }); }
  }
};

export class Room extends DurableObject {
  async open(meta, host, n, done) {
    const st = this.ctx.storage;
    if (await st.get('room')) return [409, { error: 'exists' }];
    await st.put({ meta, room: { host, n, done, wait: {}, seq: 0, key: rand(24), joins: 0 } });
    await st.setAlarm(Date.now() + LIFE);
    return [200, {}];
  }
  async alarm() { await this.ctx.storage.deleteAll(); }

  /* 참석자: 살아 있는 입장 번호가 있어야 명단(암호문)을 받음 */
  async join(b) {
    const st = this.ctx.storage, r0 = await st.get('room');
    if (!r0) return [404, { error: 'closed' }];
    let token = b.token;
    if (text(token, 40)) {
      if (!((await st.get('tok:' + token)) > Date.now())) return [401, { error: 'expired' }];
    } else {
      const now = Math.floor(Date.now() / SLOT), ok = await Promise.all([0, 1, 2].map(k => ticket(r0.key, now - k)));
      if (!text(b.ticket, 20) || !ok.includes(b.ticket)) return [401, { error: 'expired' }];
      const r = await st.get('room');
      if (!r) return [404, { error: 'closed' }];
      if (r.joins >= r.n * 10 + 100) return [429, { error: 'busy' }];
      token = rand(18); r.joins++;
      await st.put({ room: r, ['tok:' + token]: Date.now() + TOKEN_LIFE });
    }
    const r = await st.get('room');
    if (!r) return [404, { error: 'closed' }];
    return [200, { token, meta: await st.get('meta'), done: [...r.done, ...Object.keys(r.wait).map(Number)] }];
  }

  /* 참석자: 한 번 입장에 서명 하나. 이미 끝난 사람은 덮어쓸 수 없음 */
  async send(b) {
    const st = this.ctx.storage, r = await st.get('room');
    if (!r) return [404, { error: 'closed' }];
    if (!text(b.token, 40) || !text(b.data, MAX_SIG) || !Number.isInteger(b.i) || b.i < 0 || b.i >= r.n) return [400, { error: 'input' }];
    const t = await st.get('tok:' + b.token);
    /* 보냈는데 답을 못 받아 다시 보낸 경우 */
    if (t === 'used:' + b.i) return [200, {}];
    if (typeof t !== 'number' || t < Date.now()) return [401, { error: 'expired' }];
    if (r.done.includes(b.i) || r.wait[b.i]) return [409, { error: 'taken' }];
    r.seq++; r.wait[b.i] = r.seq;
    await st.put({ room: r, ['sig:' + String(r.seq).padStart(9, '0')]: { i: b.i, seq: r.seq, data: b.data }, ['tok:' + b.token]: 'used:' + b.i });
    return [200, {}];
  }

  async #host(b) { return text(b.secret, 100) ? hash(b.secret) : ''; }
  /* 담당자가 after 번까지 안전하게 저장했으면 그 서명은 서버에서 지움 */
  async #drop(r, after) {
    const old = Object.entries(r.wait).filter(([, s]) => s <= after);
    for (const [i, s] of old) { delete r.wait[i]; await this.ctx.storage.delete('sig:' + String(s).padStart(9, '0')); }
    return old.length > 0;
  }
  async poll(b) {
    const h = await this.#host(b), st = this.ctx.storage, r = await st.get('room');
    if (!r) return [404, { error: 'closed' }];
    if (h !== r.host) return [403, { error: 'host' }];
    if (!Number.isInteger(b.after) || b.after < 0 || !indexes(b.done, r.n)) return [400, { error: 'input' }];
    const dropped = await this.#drop(r, b.after);
    if (dropped || r.done.join() !== b.done.join()) { r.done = b.done; await st.put('room', r); }
    const sigs = [...(await st.list({ prefix: 'sig:', limit: 20 })).values()], now = Date.now();
    return [200, { sigs, ticket: await ticket(r.key, Math.floor(now / SLOT)), next: SLOT - now % SLOT }];
  }
  async close(b) {
    const h = await this.#host(b), st = this.ctx.storage, r = await st.get('room');
    if (!r) return [200, {}];
    if (h !== r.host) return [403, { error: 'host' }];
    /* 아직 담당자가 받아 가지 않은 서명이 있으면 먼저 받아 가게 함 */
    if (!b.force && Object.values(r.wait).some(s => s > (b.after || 0))) return [409, { error: 'more' }];
    await st.deleteAlarm(); await st.deleteAll();
    return [200, {}];
  }
}
