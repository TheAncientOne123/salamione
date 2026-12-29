// Protección contra SSRF en las URL de IA que escribe el usuario (Ollama y servidores compatibles).
// - Siempre se bloquean las direcciones de enlace local (169.254.0.0/16, fe80::/10): ahí viven los metadatos de la nube.
// - En una instalación pública (PUBLIC_DEMO=true) también se bloquean loopback y redes privadas, salvo ALLOW_PRIVATE_AI_URLS=true.
// - La comprobación se hace dos veces: antes de llamar (URL y DNS) y al conectar (lookup del agente HTTP),
//   así un dominio que resuelve a una IP interna, o que cambia de IP entre una y otra, tampoco pasa.
import dns from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';

export const publicMode = () => process.env.PUBLIC_DEMO === 'true';
export const privateAllowed = () => (process.env.ALLOW_PRIVATE_AI_URLS ? process.env.ALLOW_PRIVATE_AI_URLS === 'true' : !publicMode());

const v4ToInt = (ip) => ip.split('.').reduce((a, o) => a * 256 + Number(o), 0);
const inV4 = (ip, cidr) => {
  const [base, bits] = cidr.split('/');
  const mask = bits === '0' ? 0 : 2 ** 32 - 2 ** (32 - Number(bits));
  return (v4ToInt(ip) & mask) >>> 0 === (v4ToInt(base) & mask) >>> 0;
};

const ALWAYS_V4 = ['169.254.0.0/16', '0.0.0.0/8', '100.100.100.200/32', '192.0.0.0/24'];
const PRIVATE_V4 = ['127.0.0.0/8', '10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16', '100.64.0.0/10', '198.18.0.0/15', '224.0.0.0/4', '240.0.0.0/4'];

/** Clasifica una IP: 'blocked' (siempre), 'private' (red interna) o 'public'. */
export function classifyIp(ip) {
  let addr = ip;
  if (net.isIPv6(addr)) {
    const lower = addr.toLowerCase();
    const mapped = lower.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (mapped) addr = mapped[1];
    else {
      if (/^fe[89ab]/.test(lower)) return 'blocked'; // enlace local
      if (lower === '::' || lower === '::1' || /^f[cd]/.test(lower) || /^ff/.test(lower)) return 'private';
      return 'public';
    }
  }
  if (!net.isIPv4(addr)) return 'blocked';
  if (ALWAYS_V4.some((c) => inV4(addr, c))) return 'blocked';
  if (PRIVATE_V4.some((c) => inV4(addr, c))) return 'private';
  return 'public';
}

const denied = (ip) => {
  const k = classifyIp(ip);
  return k === 'blocked' || (k === 'private' && !privateAllowed());
};

const ssrfError = (host) =>
  Object.assign(
    new Error(
      privateAllowed()
        ? `La dirección ${host} no está permitida (enlace local o metadatos de la nube).`
        : `Por seguridad, en esta instalación pública no se permiten URL de red interna ni localhost (${host}). Usa un servidor accesible por internet, o instala SalamiOne en tu equipo para usar Ollama local.`
    ),
    { status: 400, code: 'SSRF_BLOCKED' }
  );

/** Comprobación sincrónica de la URL: protocolo y, si el host es una IP literal, su rango. */
export function checkUrlSync(raw) {
  let u;
  try {
    u = new URL(raw);
  } catch {
    throw Object.assign(new Error('La URL base no es válida.'), { status: 400 });
  }
  if (!['http:', 'https:'].includes(u.protocol)) throw Object.assign(new Error('La URL base debe empezar con http:// o https://'), { status: 400 });
  if (u.username || u.password) throw Object.assign(new Error('La URL base no puede incluir usuario ni contraseña.'), { status: 400 });
  const host = u.hostname.replace(/^\[|\]$/g, '');
  if (net.isIP(host) && denied(host)) throw ssrfError(host);
  if (!privateAllowed() && /^(localhost|.*\.localhost|.*\.local|.*\.internal)$/i.test(host)) throw ssrfError(host);
  return u;
}

/** Comprobación completa antes de usar la URL: también resuelve el DNS y revisa todas las IP. */
export async function assertSafeUrl(raw) {
  const u = checkUrlSync(raw);
  const host = u.hostname.replace(/^\[|\]$/g, '');
  if (net.isIP(host)) return u;
  let addrs;
  try {
    addrs = await dns.promises.lookup(host, { all: true });
  } catch {
    throw Object.assign(new Error(`No se pudo resolver ${host}. Revisa la URL base.`), { status: 400 });
  }
  const bad = addrs.find((a) => denied(a.address));
  if (bad) throw ssrfError(`${host} → ${bad.address}`);
  return u;
}

/** lookup para los agentes HTTP: rechaza la conexión si el nombre resuelve a una IP no permitida. */
function safeLookup(hostname, options, callback) {
  dns.lookup(hostname, { ...options, all: true }, (err, addrs) => {
    if (err) return callback(err);
    const bad = addrs.find((a) => denied(a.address));
    if (bad) return callback(ssrfError(`${hostname} → ${bad.address}`));
    if (options?.all) return callback(null, addrs);
    callback(null, addrs[0].address, addrs[0].family);
  });
}

/** Agente HTTP(S) con la comprobación al conectar, para el SDK de OpenAI (servidores compatibles y Ollama). */
export function guardedAgent(baseURL) {
  const isHttps = String(baseURL || '').startsWith('https:');
  return isHttps ? new https.Agent({ keepAlive: true, lookup: safeLookup }) : new http.Agent({ keepAlive: true, lookup: safeLookup });
}
