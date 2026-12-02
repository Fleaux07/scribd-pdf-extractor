/**
 * Prépare la page "embed" d'un document Scribd (https://www.scribd.com/embeds/<id>/content)
 * pour l'impression en PDF :
 *   1. fait défiler le lecteur page par page pour déclencher le chargement paresseux ;
 *   2. attend les images et les polices ;
 *   3. masque l'interface (barres d'outils, bordures…) et met chaque page sur sa propre
 *      page PDF, à sa taille d'origine.
 *
 * Elle ne fait qu'enregistrer ce que le navigateur affiche : une page que le lecteur
 * n'affiche pas (non chargée, réservée aux abonnés…) est simplement ignorée.
 *
 * IMPORTANT : cette fonction est sérialisée et injectée telle quelle dans l'onglet
 * (chrome.scripting.executeScript / puppeteer page.evaluate). Elle doit rester
 * autonome : aucune référence à une variable extérieure.
 *
 * @param {{pageTimeoutMs?: number, settleMs?: number, imageTimeoutMs?: number}} [options]
 * @returns {Promise<{ok: true, pageCount: number, missingPages: number[], title: string}
 *                 | {ok: false, error: string}>}
 */
export async function prepareScribdPageForPdf(options = {}) {
  const pageTimeoutMs = options.pageTimeoutMs ?? 10000;
  const settleMs = options.settleMs ?? 120;
  const imageTimeoutMs = options.imageTimeoutMs ?? 15000;

  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const waitFor = async (check, timeoutMs, stepMs = 100) => {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const value = check();
      if (value) return value;
      if (Date.now() > deadline) return null;
      await sleep(stepMs);
    }
  };
  const report = (data) => {
    try {
      if (globalThis.chrome?.runtime?.id) {
        chrome.runtime.sendMessage({ type: 'capture-progress', ...data }).catch(() => {});
      }
    } catch {
      /* popup/service worker indisponible : sans importance */
    }
  };

  // --- Bandeau de progression (retiré avant l'impression) -------------------------
  const overlay = document.createElement('div');
  overlay.id = 'spdf-overlay';
  overlay.style.cssText = [
    'position:fixed', 'z-index:2147483647', 'top:12px', 'right:12px', 'padding:10px 14px',
    'background:#1e1e1e', 'color:#fff', 'font:600 13px/1.4 system-ui,sans-serif',
    'border-radius:8px', 'box-shadow:0 4px 16px rgba(0,0,0,.35)', 'pointer-events:none',
  ].join(';');
  const setOverlay = (text) => { overlay.textContent = `Scribd PDF Extractor — ${text}`; };
  setOverlay('préparation…');
  document.documentElement.appendChild(overlay);

  try {
    // --- 1. Attendre que le lecteur soit en place ---------------------------------
    const found = await waitFor(() => document.querySelectorAll('.outer_page').length > 0, 30000, 200);
    if (!found) {
      return {
        ok: false,
        error: "Aucune page trouvée : ce n'est pas un lecteur de document Scribd, ou le document n'est pas accessible.",
      };
    }
    const outerPages = [...document.querySelectorAll('.outer_page')];
    const total = outerPages.length;

    // --- 2. Défiler pour charger chaque page --------------------------------------
    const missingPages = [];
    for (let i = 0; i < total; i++) {
      const outer = outerPages[i];
      outer.scrollIntoView({ block: 'center' });
      const page = await waitFor(() => outer.querySelector('.newpage'), pageTimeoutMs);
      if (!page) missingPages.push(i + 1);
      setOverlay(`chargement des pages ${i + 1}/${total}`);
      report({ phase: 'loading', current: i + 1, total });
      await sleep(settleMs);
    }

    // --- 3. Images et polices -----------------------------------------------------
    setOverlay('chargement des images…');
    report({ phase: 'images', current: total, total });
    const images = [...document.querySelectorAll('.outer_page .newpage img')];
    await Promise.all(
      images.map((img) => {
        img.loading = 'eager';
        if (img.complete) return null;
        return Promise.race([
          new Promise((resolve) => img.addEventListener('load', resolve, { once: true })),
          new Promise((resolve) => img.addEventListener('error', resolve, { once: true })),
          sleep(imageTimeoutMs),
        ]);
      }),
    );
    if (document.fonts?.ready) await Promise.race([document.fonts.ready, sleep(imageTimeoutMs)]);

    // --- 4. Mise en page pour l'impression ----------------------------------------
    setOverlay('mise en page…');
    const kept = outerPages.filter((outer) => outer.querySelector('.newpage'));
    if (kept.length === 0) {
      return { ok: false, error: "Aucune page n'a pu être chargée." };
    }

    // Chaîne d'ancêtres à conserver (body → … → conteneur des pages).
    for (const outer of kept) {
      for (let el = outer.parentElement; el && el !== document.documentElement; el = el.parentElement) {
        el.classList.add('spdf-chain');
      }
    }

    const sizeRules = new Map(); // nom de page CSS → règle @page
    const pageRules = [];
    kept.forEach((outer, index) => {
      const inner = outer.querySelector('.newpage');
      inner.style.display = 'block';
      const width = parseFloat(inner.style.width) || inner.offsetWidth;
      const height = parseFloat(inner.style.height) || inner.offsetHeight;
      const w = Math.round(width * 100) / 100;
      const h = Math.round(height * 100) / 100;
      const name = `spdf_${String(w).replace('.', '_')}x${String(h).replace('.', '_')}`;
      sizeRules.set(name, `@page ${name} { size: ${w}px ${h}px; margin: 0; }`);
      outer.classList.add('spdf-page');
      outer.dataset.spdfIndex = String(index);
      pageRules.push(
        `.spdf-page[data-spdf-index="${index}"] { width: ${w}px !important; height: ${h}px !important; page: ${name}; }`,
      );
    });
    kept[kept.length - 1].classList.add('spdf-last');
    outerPages.filter((outer) => !kept.includes(outer)).forEach((outer) => outer.classList.add('spdf-missing'));

    const style = document.createElement('style');
    style.id = 'spdf-style';
    style.textContent = `
      @page { margin: 0; }
      ${[...sizeRules.values()].join('\n')}
      html, body {
        margin: 0 !important; padding: 0 !important; background: #fff !important;
        overflow: visible !important; height: auto !important; width: auto !important;
        min-width: 0 !important; min-height: 0 !important;
      }
      body > :not(.spdf-chain), .spdf-chain > :not(.spdf-chain):not(.spdf-page), .spdf-missing {
        display: none !important;
      }
      .spdf-chain {
        position: static !important; overflow: visible !important; height: auto !important;
        width: auto !important; max-width: none !important; max-height: none !important;
        margin: 0 !important; padding: 0 !important; border: 0 !important;
        transform: none !important; background: #fff !important; box-shadow: none !important;
      }
      .spdf-page {
        position: relative !important; display: block !important; overflow: hidden !important;
        margin: 0 !important; padding: 0 !important; border: 0 !important; box-shadow: none !important;
        background: #fff !important; break-after: page; break-inside: avoid;
      }
      .spdf-page.spdf-last { break-after: auto; }
      .spdf-page > :not(.newpage) { display: none !important; }
      .spdf-page > .newpage {
        position: absolute !important; left: 0 !important; top: 0 !important; margin: 0 !important;
        transform: none !important; display: block !important;
      }
      ${pageRules.join('\n')}
    `;
    document.head.appendChild(style);

    // Certains éléments ajoutés par le site (iframes de suivi…) portent un style inline
    // qui l'emporte sur la feuille ci-dessus et créent une page blanche en fin de PDF :
    // on les masque en inline !important, y compris ceux ajoutés plus tard.
    const isKept = (el) =>
      el.id === 'spdf-style' || el.tagName === 'HEAD' || el.classList.contains('spdf-chain') ||
      el.classList.contains('spdf-page');
    const hideStrays = (parent) => {
      for (const el of parent.children) {
        if (!isKept(el)) el.style.setProperty('display', 'none', 'important');
      }
    };
    const chainElements = [document.documentElement, ...document.querySelectorAll('.spdf-chain')];
    chainElements.forEach(hideStrays);
    new MutationObserver(() => chainElements.forEach(hideStrays)).observe(document.documentElement, {
      childList: true,
      subtree: true,
    });

    window.scrollTo(0, 0);
    await sleep(300);

    report({ phase: 'ready', current: total, total });
    return { ok: true, pageCount: kept.length, missingPages, title: document.title };
  } catch (error) {
    return { ok: false, error: String(error?.message || error) };
  } finally {
    overlay.remove();
  }
}
