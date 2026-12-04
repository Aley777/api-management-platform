const MAP = { 'ı': 'i', 'İ': 'i', 'ß': 'ss', 'ø': 'o', 'æ': 'ae' };

function slugify(input) {
  const s = String(input)
    .replace(/[ıİßøæ]/g, (c) => MAP[c])
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/g, '');
  return s.length >= 3 ? s : 'api';
}

const SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{1,38})[a-z0-9]$/;

module.exports = { slugify, SLUG_RE };
