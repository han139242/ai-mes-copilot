export function previewPayload(documentId, version, locator, around = false) {
  const payload = { documentId, version };
  if (locator) {
    payload[around ? 'aroundLocator' : 'locator'] = locator;
  }
  return payload;
}

export function matchesPreview(result, documentId, version, expectedHash) {
  return result?.id === documentId && result.version === version && (!expectedHash || result.hash === expectedHash);
}
