// Test de bout en bout de la logique de capture, sans charger l'extension :
// ouvre le lecteur Scribd dans Chrome (via puppeteer-core), exécute la même fonction
// prepareScribdPageForPdf que l'extension, puis imprime en PDF avec les mêmes options
// que chrome.debugger → Page.printToPDF.
//
// Usage : npm run test:capture -- <lien-ou-id-scribd> [sortie.pdf]
// Variable optionnelle : CHROME_PATH (sinon chemin Windows standard).
import puppeteer from 'puppeteer-core';
import { writeFileSync } from 'node:fs';
import { prepareScribdPageForPdf } from '../src/capture.js';
import { parseScribdDocument } from '../src/scribd.js';

const [input, output = 'test-output.pdf'] = process.argv.slice(2);
const doc = parseScribdDocument(input);
if (!doc) {
  console.error('Usage : npm run test:capture -- <lien-ou-id-scribd> [sortie.pdf]');
  process.exit(1);
}

const executablePath =
  process.env.CHROME_PATH || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const browser = await puppeteer.launch({
  executablePath,
  headless: process.env.HEADFUL ? false : true,
  defaultViewport: { width: 1280, height: 900 },
});

try {
  const page = await browser.newPage();
  console.log(`Ouverture de ${doc.embedUrl}`);
  await page.goto(doc.embedUrl, { waitUntil: 'load', timeout: 60000 });

  const started = Date.now();
  const result = await page.evaluate(prepareScribdPageForPdf, {});
  console.log('Préparation :', JSON.stringify(result), `(${((Date.now() - started) / 1000).toFixed(1)} s)`);
  if (!result.ok) process.exitCode = 1;
  else {
    await page.emulateMediaType('screen');
    const pdf = await page.pdf({ printBackground: true, preferCSSPageSize: true, margin: { top: 0, right: 0, bottom: 0, left: 0 } });
    writeFileSync(output, pdf);
    const pdfPages = (Buffer.from(pdf).toString('latin1').match(/\/Type\s*\/Page[^s]/g) || []).length;
    console.log(`PDF écrit : ${output} — ${pdf.length} octets, ${pdfPages} pages PDF pour ${result.pageCount} pages capturées`);
    if (pdfPages !== result.pageCount) {
      console.error('ATTENTION : le nombre de pages PDF ne correspond pas au nombre de pages capturées.');
      process.exitCode = 1;
    }
  }
} finally {
  await browser.close();
}
