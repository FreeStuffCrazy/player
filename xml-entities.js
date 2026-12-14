// Decodes the handful of entities Plex's attribute-only XML uses, in one pass. Decoding "&amp;" first and the rest
// after would turn "&amp;lt;" (the text "&lt;") into "<": a decoded ampersand must not start another entity.
const ENTITIES = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'" };

export function decodeXmlEntities(str) {
  return String(str).replace(/&(?:amp|lt|gt|quot|#39);/g, entity => ENTITIES[entity]);
}
