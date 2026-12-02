/**
 * Utilitaires partagés (popup, service worker, tests) pour reconnaître un document Scribd.
 */

// Types de pages "document" servis par le lecteur classique. Les livres et livres audio
// (catalogue Everand, protégés par DRM) ne sont volontairement pas pris en charge.
const DOC_PATH = /scribd\.com\/(?:document|doc|presentation|embeds)\/(\d+)(?:\/([^/?#]+))?/i;

/**
 * @param {string} input  URL d'une page Scribd, ou identifiant numérique seul.
 * @returns {{id: string, slug: string | null, embedUrl: string} | null}
 */
export function parseScribdDocument(input) {
  if (!input) return null;
  const text = String(input).trim();
  let id = null;
  let slug = null;

  if (/^\d{5,}$/.test(text)) {
    id = text;
  } else {
    const match = text.match(DOC_PATH);
    if (!match) return null;
    id = match[1];
    slug = match[2] && match[2] !== 'content' ? decodeURIComponent(match[2]) : null;
  }
  return { id, slug, embedUrl: `https://www.scribd.com/embeds/${id}/content` };
}

/**
 * Construit un nom de fichier lisible : titre de l'onglet d'origine, sinon le "slug"
 * de l'URL, sinon l'identifiant.
 */
export function buildFilename(doc, sourceTitle) {
  const fromTitle = cleanTitle(sourceTitle);
  const fromSlug = doc.slug ? doc.slug.replace(/[-_]+/g, ' ') : '';
  const base = fromTitle || fromSlug || `scribd-${doc.id}`;
  return `${sanitize(base)} (scribd-${doc.id}).pdf`;
}

function cleanTitle(title) {
  if (!title) return '';
  // Ex. « Bordereau de prix | PDF | Bâtiment » → « Bordereau de prix »
  const first = String(title).split(/\s+\|\s+/)[0].trim();
  if (!first || /^scribd$/i.test(first)) return '';
  return first;
}

function sanitize(name) {
  return (
    name
      .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .replace(/[. ]+$/, '')
      .slice(0, 120) || 'document'
  );
}
