import { parseScribdDocument } from './scribd.js';

const form = document.getElementById('form');
const input = document.getElementById('input');
const detected = document.getElementById('detected');
const startButton = document.getElementById('start');
const statusBox = document.getElementById('status');
const statusDot = document.getElementById('status-dot');
const statusText = document.getElementById('status-text');
const statusError = document.getElementById('status-error');
const progress = document.getElementById('progress');

let activeTab = null;
let jobRunning = false;

function refreshDetection() {
  const doc = parseScribdDocument(input.value);
  if (!input.value.trim()) {
    detected.textContent = 'Ouvrez un document Scribd ou collez son lien.';
    detected.classList.remove('bad');
  } else if (doc) {
    detected.textContent = `Document n° ${doc.id}`;
    detected.classList.remove('bad');
  } else {
    detected.textContent = 'Lien non reconnu (attendu : scribd.com/document/…).';
    detected.classList.add('bad');
  }
  startButton.disabled = !doc || jobRunning;
}

function renderJob(job) {
  jobRunning = job?.status === 'running';
  if (!job) {
    statusBox.hidden = true;
    refreshDetection();
    return;
  }
  statusBox.hidden = false;
  statusDot.className = `dot ${job.status}`;
  statusText.textContent = job.step || '';
  statusError.hidden = !job.error;
  statusError.textContent = job.error || '';
  const showProgress = jobRunning && job.total > 0;
  progress.hidden = !showProgress;
  if (showProgress) progress.value = Math.round((job.current / job.total) * 100);
  refreshDetection();
}

async function init() {
  [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (activeTab?.url && parseScribdDocument(activeTab.url)) input.value = activeTab.url;

  const { job } = await chrome.storage.session.get('job');
  renderJob(job);

  chrome.storage.session.onChanged.addListener((changes) => {
    if (changes.job) renderJob(changes.job.newValue);
  });
  input.addEventListener('input', refreshDetection);
  input.focus();
}

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  startButton.disabled = true;
  const fromActiveTab = activeTab?.url && input.value.trim() === activeTab.url;
  const response = await chrome.runtime.sendMessage({
    type: 'start-extraction',
    input: input.value,
    sourceTabId: activeTab?.id,
    sourceTitle: fromActiveTab ? activeTab.title : undefined,
  });
  if (!response?.ok) {
    renderJob({ status: 'error', step: 'Impossible de lancer l’extraction', error: response?.error });
  }
  // En cas de succès, un onglet s'ouvre et la popup se ferme d'elle-même.
});

init();
