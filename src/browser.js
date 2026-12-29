// Arranque del navegador del sistema para imprimir PDF (puppeteer-core no descarga Chromium).
// Prueba cada candidato en orden hasta que uno inicie: así una actualización a medias de Edge
// (que hace salir al proceso enseguida) no rompe la exportación si hay Chrome instalado.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import puppeteer from 'puppeteer-core';
import { semaphore } from './limits.js';

// Cada PDF abre un navegador: se limitan los simultáneos para que varias descargas a la vez no tumben el servidor.
const pdfSlots = semaphore(Number(process.env.MAX_PDF_CONCURRENCY || 2), {
  waitMs: 45000,
  busyMessage: 'Hay muchos PDF generándose en este momento. Prueba de nuevo en unos segundos.',
});

export function browserCandidates() {
  return [
    process.env.CHROME_PATH,
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
    process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Google/Chrome/Application/chrome.exe'),
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/usr/bin/microsoft-edge',
  ].filter((p) => p && fs.existsSync(p));
}

/** Devuelve { browser, close } con un perfil temporal propio. Respeta el límite de navegadores simultáneos. */
export async function launchBrowser() {
  const release = await pdfSlots.acquire();
  try {
    const b = await launchOne();
    return {
      browser: b.browser,
      async close() {
        try {
          await b.close();
        } finally {
          release();
        }
      },
    };
  } catch (e) {
    release();
    throw e;
  }
}

async function launchOne() {
  const errors = [];
  for (const executablePath of browserCandidates()) {
    const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'salamione-'));
    try {
      const browser = await puppeteer.launch({ executablePath, headless: true, userDataDir, args: ['--no-sandbox', '--disable-gpu', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost', '--proxy-server=127.0.0.1:9', '--proxy-bypass-list=<-loopback>'] });
      return {
        browser,
        async close() {
          await browser.close();
          fs.rmSync(userDataDir, { recursive: true, force: true });
        },
      };
    } catch (e) {
      errors.push(`${path.basename(executablePath)}: ${e.message.split('\n')[0]}`);
      fs.rmSync(userDataDir, { recursive: true, force: true });
    }
  }
  throw Object.assign(
    new Error(`No se pudo abrir Chrome ni Edge para generar el PDF. ${errors.join(' · ') || 'No hay ninguno instalado.'} Configura CHROME_PATH en .env.`),
    { status: 500 }
  );
}
