// Límites de uso en memoria: solicitudes por usuario (o IP) y concurrencia de tareas pesadas (PDF).
// Para una sola instancia alcanza; con varias instancias habría que moverlo a Redis.

const buckets = new Map(); // clave → marcas de tiempo

/**
 * Middleware de límite por ventana deslizante.
 * name: grupo (p. ej. "chat"); max: solicitudes; windowMs: ventana; demoMax: tope para cuentas de prueba.
 */
export function rateLimit(name, { max, windowMs, demoMax = max, message } = {}) {
  return (req, res, next) => {
    const who = req.user?.id || req.ip;
    const cap = req.user?.is_demo ? demoMax : max;
    const key = `${name}:${who}`;
    const now = Date.now();
    const list = (buckets.get(key) || []).filter((t) => now - t < windowMs);
    if (list.length >= cap) {
      const retry = Math.ceil((windowMs - (now - list[0])) / 1000);
      res.setHeader('Retry-After', String(retry));
      return res.status(429).json({ error: message || `Llegaste al límite de uso (${cap} cada ${Math.round(windowMs / 60000)} min). Prueba de nuevo en ${retry > 90 ? `${Math.ceil(retry / 60)} min` : `${retry} s`}.` });
    }
    list.push(now);
    buckets.set(key, list);
    next();
  };
}

// Limpieza periódica de contadores vencidos (evita que la memoria crezca).
setInterval(() => {
  const now = Date.now();
  for (const [k, list] of buckets) if (!list.length || now - list.at(-1) > 60 * 60 * 1000) buckets.delete(k);
}, 10 * 60 * 1000).unref();

/** Semáforo: como máximo `max` tareas a la vez; las demás esperan hasta `waitMs` y luego fallan con 503. */
export function semaphore(max, { waitMs = 30000, busyMessage = 'El servidor está ocupado. Prueba de nuevo en unos segundos.' } = {}) {
  let active = 0;
  const queue = [];
  const release = () => {
    active--;
    const next = queue.shift();
    if (next) {
      clearTimeout(next.timer);
      active++;
      next.resolve(release);
    }
  };
  return {
    get active() {
      return active;
    },
    get waiting() {
      return queue.length;
    },
    acquire() {
      if (active < max) {
        active++;
        return Promise.resolve(release);
      }
      return new Promise((resolve, reject) => {
        const item = { resolve };
        item.timer = setTimeout(() => {
          queue.splice(queue.indexOf(item), 1);
          reject(Object.assign(new Error(busyMessage), { status: 503 }));
        }, waitMs);
        queue.push(item);
      });
    },
  };
}
