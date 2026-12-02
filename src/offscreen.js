// Document "offscreen" : reçoit le PDF en morceaux base64, assemble un Blob et renvoie
// son URL (blob:chrome-extension://…) au service worker pour chrome.downloads.

/** @type {Map<string, {chunks: Uint8Array[], url?: string}>} */
const jobs = new Map();

function decodeBase64(data) {
  const binary = atob(data);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.target !== 'offscreen') return false;
  const { type, jobId } = message;

  if (type === 'pdf-chunk') {
    const job = jobs.get(jobId) ?? { chunks: [] };
    job.chunks.push(decodeBase64(message.data));
    jobs.set(jobId, job);
    sendResponse({ ok: true });
  } else if (type === 'pdf-finalize') {
    const job = jobs.get(jobId);
    if (!job) {
      sendResponse({ ok: false });
    } else {
      job.url = URL.createObjectURL(new Blob(job.chunks, { type: 'application/pdf' }));
      job.chunks = [];
      sendResponse({ ok: true, url: job.url });
    }
  } else if (type === 'pdf-release') {
    const job = jobs.get(jobId);
    if (job?.url) URL.revokeObjectURL(job.url);
    jobs.delete(jobId);
    sendResponse({ ok: true });
  } else {
    sendResponse({ ok: false });
  }
  return false;
});
