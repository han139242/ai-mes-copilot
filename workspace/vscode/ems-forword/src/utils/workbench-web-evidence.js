import { answerBlocks, answerTokens } from './private-knowledge.js';

export function webUrl(value) {
  try {
    const url = new URL(value);
    return ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password ? url.href : null;
  } catch {
    return null;
  }
}

function plain(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function citedPassages(answer) {
  const passages = new Map();
  for (const block of answerBlocks(answer)) {
    if (block.kind === 'code') continue;
    const parts = block.kind === 'table' ? [...block.headers, ...block.rows.flat()] : block.items || [block.text];
    for (const part of parts) {
      const tokens = answerTokens(part);
      const ids = new Set(tokens.filter(({ kind }) => kind === 'citation').map(({ id }) => id));
      if (!ids.size || !tokens.some(({ kind, text }) => kind !== 'citation' && text.trim())) continue;
      const passage = tokens
        .map(({ text }) => text)
        .join('')
        .trim();
      for (const id of ids) {
        if (!passages.has(id)) passages.set(id, new Set());
        passages.get(id).add(passage);
      }
    }
  }
  return passages;
}

export function workbenchWebEvidence(research, answer) {
  const rows = Array.isArray(research?.sources) ? research.sources : [];
  const passages = citedPassages(answer);
  const sources = rows
    .filter((source) => source?.kind === 'web')
    .map((source) => {
      const url = plain(source.url);
      const href = webUrl(url);
      const host = href ? new URL(href).hostname : '';
      return {
        id: plain(source.id),
        title: plain(source.name) || host || '未提供网页标题',
        url: href ? url : '',
        href,
        host,
        site: plain(source.site),
        date: plain(source.date),
        accessedAt: plain(source.accessedAt),
        excerpt: plain(source.text),
        passages: [...(passages.get(source.id) || [])],
      };
    });
  const notices = Array.isArray(research?.notices) ? research.notices.map(plain).filter(Boolean) : [];
  return { query: plain(research?.query), notices: [...new Set(notices)], sources };
}
