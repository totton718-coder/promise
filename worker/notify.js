/* 언제모여 — 알림 보내는 Worker
   "모두 응답했다"는 연락을 받으면, 방 상태를 직접 확인하고 관리자에게 웹 푸시를 보낸다.
   브라우저가 직접 못 보내는 이유: 보낼 때 쓰는 VAPID 비밀키는 공개하면 안 되기 때문.

   Cloudflare 설정값
     공개값(Variables)  VAPID_PUBLIC, FB_PROJECT, FB_KEY, SITE, ALLOW_ORIGIN
     비밀값(Secrets)    VAPID_PRIVATE          <- 절대 저장소에 넣지 않는다
     선택(Variables)    VAPID_SUBJECT (기본 mailto:noreply@example.com)
*/

const enc = new TextEncoder();
const b64uDec = s => { s = s.replace(/-/g,'+').replace(/_/g,'/'); s += '='.repeat((4 - s.length%4) % 4);
  const t = atob(s), o = new Uint8Array(t.length);
  for (let i=0;i<t.length;i++) o[i] = t.charCodeAt(i); return o; };
const b64uEnc = b => { let s=''; for (const c of b) s += String.fromCharCode(c);
  return btoa(s).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,''); };
const cat = (...a) => { const n=a.reduce((s,x)=>s+x.length,0), o=new Uint8Array(n); let i=0;
  for (const x of a){ o.set(x,i); i+=x.length; } return o; };

async function hmac(key, data){
  const k = await crypto.subtle.importKey('raw', key, {name:'HMAC',hash:'SHA-256'}, false, ['sign']);
  return new Uint8Array(await crypto.subtle.sign('HMAC', k, data));
}
const hkdf = async (salt, ikm, info, len) =>
  (await hmac(await hmac(salt, ikm), cat(info, new Uint8Array([1])))).slice(0, len);

/* 본문 암호화 (RFC 8291, aes128gcm) */
async function encryptBody(text, uaPubB64, authB64){
  const uaPub = b64uDec(uaPubB64), auth = b64uDec(authB64);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const kp = await crypto.subtle.generateKey({name:'ECDH',namedCurve:'P-256'}, true, ['deriveBits']);
  const asPub = new Uint8Array(await crypto.subtle.exportKey('raw', kp.publicKey));
  const uaKey = await crypto.subtle.importKey('raw', uaPub, {name:'ECDH',namedCurve:'P-256'}, false, []);
  const shared = new Uint8Array(await crypto.subtle.deriveBits({name:'ECDH',public:uaKey}, kp.privateKey, 256));

  const ikm = await hkdf(auth, shared, cat(enc.encode('WebPush: info'), new Uint8Array([0]), uaPub, asPub), 32);
  const cek = await hkdf(salt, ikm, cat(enc.encode('Content-Encoding: aes128gcm'), new Uint8Array([0])), 16);
  const nonce = await hkdf(salt, ikm, cat(enc.encode('Content-Encoding: nonce'), new Uint8Array([0])), 12);

  const key = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['encrypt']);
  const ct = new Uint8Array(await crypto.subtle.encrypt({name:'AES-GCM', iv:nonce}, key,
    cat(enc.encode(text), new Uint8Array([2]))));          // 2 = 마지막 레코드

  const hdr = new Uint8Array(21);
  hdr.set(salt, 0); new DataView(hdr.buffer).setUint32(16, 4096); hdr[20] = asPub.length;
  return cat(hdr, asPub, ct);
}

/* 보낸 사람 증명 (RFC 8292) */
async function vapidHeader(endpoint, pubB64, privB64, sub){
  const head = b64uEnc(enc.encode(JSON.stringify({typ:'JWT',alg:'ES256'})));
  const body = b64uEnc(enc.encode(JSON.stringify(
    {aud:new URL(endpoint).origin, exp:Math.floor(Date.now()/1000)+12*3600, sub})));
  const j = await crypto.subtle.exportKey('jwk', await crypto.subtle.importKey(
    'raw', b64uDec(pubB64), {name:'ECDSA',namedCurve:'P-256'}, true, []));
  const k = await crypto.subtle.importKey('jwk',
    {kty:'EC',crv:'P-256',x:j.x,y:j.y,d:privB64,ext:true},
    {name:'ECDSA',namedCurve:'P-256'}, false, ['sign']);
  const sig = new Uint8Array(await crypto.subtle.sign(
    {name:'ECDSA',hash:'SHA-256'}, k, enc.encode(head+'.'+body)));
  return `vapid t=${head}.${body}.${b64uEnc(sig)}, k=${pubB64}`;
}

/* Firestore가 주는 타입 붙은 값을 평범한 값으로 */
function plain(v){
  if (v == null) return null;
  if ('stringValue'  in v) return v.stringValue;
  if ('integerValue' in v) return Number(v.integerValue);
  if ('doubleValue'  in v) return v.doubleValue;
  if ('booleanValue' in v) return v.booleanValue;
  if ('nullValue'    in v) return null;
  if ('arrayValue'   in v) return (v.arrayValue.values || []).map(plain);
  if ('mapValue'     in v) return fields(v.mapValue.fields || {});
  return null;
}
const fields = f => Object.fromEntries(Object.entries(f).map(([k,v]) => [k, plain(v)]));
/* 사이트의 Core.keyOf와 같아야 한다 */
const keyOf = n => 'm_' + String(n).replace(/[\/.#$\[\]\s]/g, '_');

const cors = (res, origin) => { res.headers.set('Access-Control-Allow-Origin', origin);
  res.headers.set('Access-Control-Allow-Headers','Content-Type');
  res.headers.set('Access-Control-Allow-Methods','POST, OPTIONS');
  res.headers.set('Vary','Origin'); return res; };
const json = (o, s=200) => new Response(JSON.stringify(o), {status:s, headers:{'Content-Type':'application/json'}});

export default {
  async fetch(req, env){
    const origin = env.ALLOW_ORIGIN || 'https://totton718-coder.github.io';
    if (req.method === 'OPTIONS') return cors(new Response(null,{status:204}), origin);
    if (req.method !== 'POST')    return cors(json({error:'POST만 받아요'},405), origin);

    let body; try{ body = await req.json(); }catch(e){ return cors(json({error:'본문이 JSON이 아니에요'},400), origin); }
    const room = String(body.room || '').replace(/[^A-Za-z0-9_-]/g,'').slice(0,40);
    if (!room) return cors(json({error:'방 번호가 없어요'},400), origin);

    const base = `https://firestore.googleapis.com/v1/projects/${env.FB_PROJECT}` +
                 `/databases/(default)/documents/rooms/${room}`;
    /* 부른 쪽 말을 믿지 않고 직접 확인한다 */
    const rRes = await fetch(`${base}?key=${env.FB_KEY}`);
    if (!rRes.ok) return cors(json({sent:false, why:'방을 못 읽었어요'},404), origin);
    const r = fields((await rRes.json()).fields || {});

    const push = r.push;
    if (!push || !push.endpoint) return cors(json({sent:false, why:'알림을 켜 둔 사람이 없어요'}), origin);

    const people = (r.people || []).map(p => p && p.name).filter(Boolean);
    if (!people.length) return cors(json({sent:false, why:'사람이 없어요'}), origin);

    const mRes = await fetch(`${base}/marks?key=${env.FB_KEY}&pageSize=300`);
    const docs = mRes.ok ? ((await mRes.json()).documents || []) : [];
    const have = new Set(docs.map(d => d.name.split('/').pop()));
    const done = people.filter(n => have.has(keyOf(n))).length;
    if (done < people.length)
      return cors(json({sent:false, why:`아직 ${done}/${people.length}명`}), origin);

    const site = (env.SITE || 'https://totton718-coder.github.io/promise/').replace(/\/?$/,'/');
    const payload = JSON.stringify({
      title: r.title || '언제모여',
      body : `${people.length}명 모두 응답했어요. 날짜를 정해 보세요.`,
      url  : `${site}?r=${room}`,
      tag  : 'done-' + room          // 같은 방 알림은 쌓이지 않고 덮어쓴다
    });

    let res;
    try{
      res = await fetch(push.endpoint, {
        method : 'POST',
        headers: {
          'Authorization'   : await vapidHeader(push.endpoint, env.VAPID_PUBLIC, env.VAPID_PRIVATE,
                                                env.VAPID_SUBJECT || 'mailto:noreply@example.com'),
          'Content-Encoding': 'aes128gcm',
          'Content-Type'    : 'application/octet-stream',
          'TTL'             : '86400',
          'Urgency'         : 'normal'
        },
        body: await encryptBody(payload, push.p256dh, push.auth)
      });
    }catch(e){ return cors(json({sent:false, why:'보내다 실패: '+e.message},502), origin); }

    /* 404·410이면 구독이 만료된 것. 사이트가 다시 켜도록 알려 준다 */
    return cors(json({sent: res.ok, status: res.status,
                      gone: res.status===404 || res.status===410}), origin);
  }
};
