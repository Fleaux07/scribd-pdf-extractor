import { prepareScribdPageForPdf } from './capture.js';
import { parseScribdDocument, buildFilename } from './scribd.js';

const JOB_KEY = 'job';
const OFFSCREEN_URL = 'src/offscreen.html';

/** Une seule extraction à la fois. */
let running = false;

// ---------------------------------------------------------------------------------
// État de la tâche (lu par la popup via chrome.storage.session)
// ---------------------------------------------------------------------------------
async function setJob(patch) {
  const { [JOB_KEY]: current = {} } = await chrome.storage.session.get(JOB_KEY);
  const job = { ...current, ...patch, updatedAt: Date.now() };
  await chrome.storage.session.set({ [JOB_KEY]: job });
  return job;
}

async function setBadge(text, color = '#c0392b') {
  await chrome.action.setBadgeBackgroundColor({ color });
  await chrome.action.setBadgeText({ text });
}

// ---------------------------------------------------------------------------------
// Messages
// ---------------------------------------------------------------------------------
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type === 'start-extraction') {
    startExtraction(message).then(sendResponse, (error) => sendResponse({ ok: false, error: String(error) }));
    return true; // réponse asynchrone
  }
  if (message?.type === 'capture-progress' && sender.tab) {
    const { phase, current, total } = message;
    const label = phase === 'loading' ? `Chargement des pages ${current}/${total}` : 'Chargement des images…';
    setJob({ status: 'running', step: label, current, total });
    setBadge(total ? `${Math.floor((current / total) * 100)}%` : '…', '#2c3e50');
  }
  return false;
});

async function startExtraction({ input, sourceTabId, sourceTitle }) {
  if (running) return { ok: false, error: 'Une extraction est déjà en cours.' };
  const doc = parseScribdDocument(input);
  if (!doc) {
    return { ok: false, error: "Lien non reconnu. Ouvrez une page « scribd.com/document/… » ou collez son lien." };
  }
  running = true;
  // Lancée sans attendre : la popup se ferme dès que le nouvel onglet prend le focus.
  runJob(doc, sourceTabId, sourceTitle).finally(() => {
    running = false;
  });
  return { ok: true, docId: doc.id };
}

// ---------------------------------------------------------------------------------
// Déroulement d'une extraction
// ---------------------------------------------------------------------------------
async function runJob(doc, sourceTabId, sourceTitle) {
  let tabId;
  const filename = buildFilename(doc, sourceTitle);
  await setJob({ status: 'running', docId: doc.id, filename, step: 'Ouverture du lecteur…', error: null });
  await setBadge('…', '#2c3e50');

  try {
    const sourceTab = sourceTabId ? await chrome.tabs.get(sourceTabId).catch(() => null) : null;
    const tab = await chrome.tabs.create({
      url: doc.embedUrl,
      active: true, // un onglet visible : Chrome ne ralentit pas son chargement
      ...(sourceTab ? { index: sourceTab.index + 1, windowId: sourceTab.windowId } : {}),
    });
    tabId = tab.id;
    await waitForTabComplete(tabId);

    await setJob({ step: 'Chargement des pages…' });
    const [injection] = await chrome.scripting.executeScript({
      target: { tabId },
      func: prepareScribdPageForPdf,
      args: [{}],
    });
    const result = injection?.result;
    if (!result?.ok) throw new Error(result?.error || "Échec de la préparation de la page.");

    await setJob({ step: `Génération du PDF (${result.pageCount} pages)…` });
    await setBadge('PDF', '#2c3e50');
    const chunks = await printTabToPdf(tabId);

    await setJob({ step: 'Téléchargement…' });
    await downloadPdf(chunks, filename);

    await chrome.tabs.remove(tabId).catch(() => {});
    tabId = undefined;
    if (sourceTab) await chrome.tabs.update(sourceTab.id, { active: true }).catch(() => {});

    const missing = result.missingPages.length;
    await setJob({
      status: 'done',
      step: `PDF enregistré : ${result.pageCount} pages` + (missing ? ` (${missing} page(s) non chargée(s))` : ''),
      missingPages: result.missingPages,
    });
    await setBadge('OK', '#27ae60');
  } catch (error) {
    console.error('[Scribd PDF Extractor]', error);
    await setJob({ status: 'error', step: 'Erreur', error: String(error?.message || error) });
    await setBadge('ERR', '#c0392b');
    // On laisse l'onglet ouvert en cas d'erreur pour pouvoir inspecter la page.
  }
}

function waitForTabComplete(tabId, timeoutMs = 60000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      chrome.tabs.onUpdated.removeListener(listener);
      reject(new Error("Le lecteur Scribd n'a pas fini de charger (délai dépassé)."));
    }, timeoutMs);
    const listener = (id, info) => {
      if (id === tabId && info.status === 'complete') {
        clearTimeout(timer);
        chrome.tabs.onUpdated.removeListener(listener);
        resolve();
      }
    };
    chrome.tabs.onUpdated.addListener(listener);
    chrome.tabs.get(tabId).then((tab) => {
      if (tab.status === 'complete') listener(tabId, { status: 'complete' });
    });
  });
}

// ---------------------------------------------------------------------------------
// Impression PDF via le protocole DevTools (chrome.debugger)
// ---------------------------------------------------------------------------------
async function printTabToPdf(tabId) {
  const target = { tabId };
  await chrome.debugger.attach(target, '1.3');
  try {
    // Ignore d'éventuelles feuilles de style @media print du site.
    await chrome.debugger.sendCommand(target, 'Emulation.setEmulatedMedia', { media: 'screen' });
    const params = {
      printBackground: true,
      preferCSSPageSize: true,
      marginTop: 0,
      marginBottom: 0,
      marginLeft: 0,
      marginRight: 0,
      displayHeaderFooter: false,
      generateDocumentOutline: false,
    };

    // Mode flux (gros documents) avec repli sur la réponse base64 en un bloc.
    try {
      const { stream } = await chrome.debugger.sendCommand(target, 'Page.printToPDF', {
        ...params,
        transferMode: 'ReturnAsStream',
      });
      const chunks = [];
      for (;;) {
        const { data, base64Encoded, eof } = await chrome.debugger.sendCommand(target, 'IO.read', {
          handle: stream,
          size: 4 * 1024 * 1024,
        });
        if (data) chunks.push(base64Encoded ? data : btoa(data));
        if (eof) break;
      }
      await chrome.debugger.sendCommand(target, 'IO.close', { handle: stream }).catch(() => {});
      return chunks;
    } catch (streamError) {
      console.warn('[Scribd PDF Extractor] mode flux indisponible, repli base64', streamError);
      const { data } = await chrome.debugger.sendCommand(target, 'Page.printToPDF', params);
      return [data];
    }
  } finally {
    await chrome.debugger.detach(target).catch(() => {});
  }
}

// ---------------------------------------------------------------------------------
// Téléchargement : le service worker n'a pas URL.createObjectURL, on passe par un
// document "offscreen" qui assemble le Blob et fournit son URL.
// ---------------------------------------------------------------------------------
async function ensureOffscreen() {
  const contexts = await chrome.runtime.getContexts({
    contextTypes: ['OFFSCREEN_DOCUMENT'],
    documentUrls: [chrome.runtime.getURL(OFFSCREEN_URL)],
  });
  if (contexts.length) return;
  await chrome.offscreen.createDocument({
    url: OFFSCREEN_URL,
    reasons: ['BLOBS'],
    justification: 'Assembler le PDF généré en Blob pour le télécharger.',
  });
}

async function downloadPdf(base64Chunks, filename) {
  await ensureOffscreen();
  const jobId = crypto.randomUUID();
  for (const data of base64Chunks) {
    await chrome.runtime.sendMessage({ target: 'offscreen', type: 'pdf-chunk', jobId, data });
  }
  const { url } = await chrome.runtime.sendMessage({ target: 'offscreen', type: 'pdf-finalize', jobId });
  if (!url) throw new Error("Impossible de créer le fichier PDF.");

  const downloadId = await chrome.downloads.download({ url, filename, saveAs: false, conflictAction: 'uniquify' });
  await waitForDownload(downloadId);
  await chrome.runtime.sendMessage({ target: 'offscreen', type: 'pdf-release', jobId }).catch(() => {});
}

function waitForDownload(downloadId, timeoutMs = 120000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(done, timeoutMs);
    function done(error) {
      clearTimeout(timer);
      chrome.downloads.onChanged.removeListener(listener);
      error ? reject(error) : resolve();
    }
    function listener(delta) {
      if (delta.id !== downloadId || !delta.state) return;
      if (delta.state.current === 'complete') done();
      if (delta.state.current === 'interrupted') {
        chrome.downloads.search({ id: downloadId }).then(([item]) => {
          done(new Error(`Téléchargement interrompu (${item?.error || 'raison inconnue'}).`));
        }, () => done(new Error('Téléchargement interrompu.')));
      }
    }
    chrome.downloads.onChanged.addListener(listener);
  });
}
