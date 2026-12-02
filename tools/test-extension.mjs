// Test de bout en bout de l'extension elle-même : charge le dossier du projet comme
// extension non empaquetée dans Chrome (headless), lance une extraction comme le
// ferait la popup, et vérifie que le PDF arrive dans .test-downloads/.
//
// Usage : npm run test:extension -- <lien-ou-id-scribd>
// Variable optionnelle : CHROME_PATH (sinon chemin Windows standard).
import puppeteer from 'puppeteer-core';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const projectDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const downloadDir = join(projectDir, '.test-downloads');
const input = process.argv[2];
if (!input) {
  console.error('Usage : npm run test:extension -- <lien-ou-id-scribd>');
  process.exit(1);
}

rmSync(downloadDir, { recursive: true, force: true });
mkdirSync(downloadDir, { recursive: true });

// Profil jetable dont le dossier de téléchargement pointe vers .test-downloads
// (chemin Windows avec antislashs, sinon Chrome échoue en FILE_FAILED).
const userDataDir = mkdtempSync(join(tmpdir(), 'scribd-pdf-ext-'));
mkdirSync(join(userDataDir, 'Default'), { recursive: true });
writeFileSync(
  join(userDataDir, 'Default', 'Preferences'),
  JSON.stringify({ download: { default_directory: downloadDir, prompt_for_download: false } }),
);

const browser = await puppeteer.launch({
  executablePath: process.env.CHROME_PATH || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  userDataDir,
  headless: true,
  pipe: true,
  enableExtensions: true,
  defaultViewport: { width: 1280, height: 900 },
});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

try {
  const extensionId = await browser.installExtension(projectDir);
  console.log(`Extension chargée : ${extensionId}`);

  // Onglet source : la page du document, pour récupérer son titre comme le fait la popup.
  const source = await browser.newPage();
  await source.goto(input.startsWith('http') ? input : `https://www.scribd.com/document/${input}`, {
    waitUntil: 'domcontentloaded',
  });
  const sourceTitle = await source.title();

  const popup = await browser.newPage();
  await popup.goto(`chrome-extension://${extensionId}/src/popup.html`);
  const response = await popup.evaluate(
    (message) => chrome.runtime.sendMessage(message),
    { type: 'start-extraction', input, sourceTitle },
  );
  if (!response?.ok) throw new Error(`Démarrage refusé : ${response?.error}`);

  let job;
  for (let i = 0; i < 600; i++) {
    await sleep(1000);
    job = await popup.evaluate(async () => (await chrome.storage.session.get('job')).job);
    if (job?.status === 'done' || job?.status === 'error') break;
  }
  console.log(`État final : ${job?.status} — ${job?.step}${job?.error ? ` — ${job.error}` : ''}`);

  const files = existsSync(downloadDir) ? readdirSync(downloadDir).filter((f) => f.endsWith('.pdf')) : [];
  for (const file of files) {
    const path = join(downloadDir, file);
    const isPdf = readFileSync(path).subarray(0, 5).toString() === '%PDF-';
    console.log(`Téléchargé : ${file} (${statSync(path).size} octets, en-tête PDF ${isPdf ? 'OK' : 'INVALIDE'})`);
  }
  if (job?.status !== 'done' || files.length !== 1) process.exitCode = 1;
} finally {
  await browser.close();
  rmSync(userDataDir, { recursive: true, force: true });
}
