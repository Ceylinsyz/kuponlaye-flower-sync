// Signed cart lines. The catalog API signs each product's id, name, price, image
// and ÇiçekSepeti link with HMAC-SHA256. Checkout verifies the token, so a browser
// cannot tamper with a price or invent a product that the upstream catalog never returned.
const encoder = new TextEncoder();
const decoder = new TextDecoder();

const toBase64Url = bytes => {
 let binary = '';
 for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
 return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
};
const fromBase64Url = value => {
 const normalized = String(value).replace(/-/g, '+').replace(/_/g, '/');
 const binary = atob(normalized + '='.repeat((4 - normalized.length % 4) % 4));
 const bytes = new Uint8Array(binary.length);
 for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
 return bytes;
};

let cachedKey = null, cachedSecret = '';
async function hmacKey(env) {
 const secret = typeof env?.AUTH_SESSION_KEY === 'string' && env.AUTH_SESSION_KEY.length >= 8
  ? env.AUTH_SESSION_KEY : 'kuponlaye-flower-local-key';
 if (cachedKey && cachedSecret === secret) return cachedKey;
 cachedSecret = secret;
 cachedKey = await crypto.subtle.importKey('raw', encoder.encode(secret), {name: 'HMAC', hash: 'SHA-256'}, false, ['sign', 'verify']);
 return cachedKey;
}

export async function signFlowerItem(env, payload) {
 const body = toBase64Url(encoder.encode(JSON.stringify(payload)));
 const signature = new Uint8Array(await crypto.subtle.sign('HMAC', await hmacKey(env), encoder.encode(body)));
 return body + '.' + toBase64Url(signature);
}

export async function verifyFlowerItem(env, token) {
 if (typeof token !== 'string' || token.length < 8 || token.length > 2000) return null;
 const dot = token.indexOf('.');
 if (dot < 1 || dot === token.length - 1) return null;
 const body = token.slice(0, dot), signature = token.slice(dot + 1);
 try {
  const ok = await crypto.subtle.verify('HMAC', await hmacKey(env), fromBase64Url(signature), encoder.encode(body));
  if (!ok) return null;
  const payload = JSON.parse(decoder.decode(fromBase64Url(body)));
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
  if (typeof payload.id !== 'string' || !payload.id || payload.id.length > 120) return null;
  if (typeof payload.name !== 'string' || !payload.name || payload.name.length > 180) return null;
  if (!Number.isSafeInteger(payload.priceCents) || payload.priceCents < 1) return null;
  return payload;
 } catch { return null; }
}
