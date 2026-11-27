import { sliceUtf16 } from './text.js';

let pending;
let pendingKnowledge;

// Drafts from private knowledge are carried in memory for the current login only.
export function queueBusinessDraft(text, ownerToken) {
  const value = sliceUtf16(String(text || ''), 500);
  if (!value.trim() || !ownerToken) return () => {};
  const handoff = { text: value, ownerToken };
  pending = handoff;
  return () => {
    if (pending === handoff) pending = undefined;
  };
}

export function takeBusinessDraft(ownerToken) {
  const handoff = pending;
  pending = undefined;
  return handoff?.ownerToken === ownerToken ? handoff?.text || '' : '';
}

export function queueKnowledgeHandoff(payload, ownerToken) {
  if (!payload || typeof payload !== 'object' || !ownerToken) return () => {};
  const handoff = {
    text: typeof payload.text === 'string' ? sliceUtf16(payload.text, 500) : '',
    source: payload.source || 'mine',
    retrievalMode: payload.retrievalMode || 'auto',
    document: payload.document || null,
    ownerToken,
  };
  pendingKnowledge = handoff;
  return () => {
    if (pendingKnowledge === handoff) pendingKnowledge = undefined;
  };
}

export function takeKnowledgeHandoff(ownerToken) {
  const handoff = pendingKnowledge;
  pendingKnowledge = undefined;
  return handoff?.ownerToken === ownerToken ? handoff : null;
}
