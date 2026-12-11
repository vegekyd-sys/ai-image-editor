const RANGE_BYTES = 4 * 1024 * 1024;
const MAX_BYTES = 200 * 1024 * 1024;

async function readBytes(response, limit) {
  const length = response.headers.get('content-length');
  if (length !== null && Number(length) > limit) {
    await response.body?.cancel();
    throw new Error('Generated original exceeds the permitted size.');
  }
  const chunks = [];
  let received = 0;
  for await (const chunk of response.body ?? []) {
    received += chunk.length;
    if (received > limit) throw new Error('Generated original exceeds the permitted size.');
    chunks.push(chunk);
  }
  if (!received || (length !== null && Number(length) !== received)) throw new Error('Incomplete original download.');
  return Buffer.concat(chunks, received);
}

async function fetchOriginalRange(url, offset, total, etag) {
  const end = total === undefined ? RANGE_BYTES - 1 : Math.min(offset + RANGE_BYTES, total) - 1;
  const response = await fetch(url, {
    headers: { Range: `bytes=${offset}-${end}`, ...(etag ? { 'If-Range': etag } : {}) },
    signal: AbortSignal.timeout(90_000),
    redirect: 'error',
  });
  if (response.status === 200 && offset === 0) {
    // Some storage endpoints do not honor a Range header.
    const bytes = await readBytes(response, MAX_BYTES);
    return { bytes, total: bytes.length };
  }
  const match = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(response.headers.get('content-range') ?? '');
  const actualEtag = response.headers.get('etag');
  const actualStart = Number(match?.[1]), actualEnd = Number(match?.[2]), actualTotal = Number(match?.[3]);
  if (response.status !== 206 || !match || actualStart !== offset || actualTotal > MAX_BYTES || actualTotal <= actualEnd
    || actualEnd !== Math.min(end, actualTotal - 1) || (total !== undefined && actualTotal !== total) || (etag && actualEtag !== etag)) {
    await response.body?.cancel();
    throw new Error(`Unexpected original download range (HTTP ${response.status}).`);
  }
  const expected = actualEnd - offset + 1;
  const bytes = await readBytes(response, expected);
  if (bytes.length !== expected) throw new Error('Incomplete image byte range.');
  return { bytes, total: actualTotal, etag: actualEtag };
}

/** Download completed originals independently of generation. Retry only failed byte ranges. */
export async function downloadImageOriginal(uri) {
  const url = new URL(uri);
  if (url.protocol !== 'https:' || url.username || url.password) throw new Error('Generated originals require an HTTPS URL.');
  let total;
  let etag;
  let offset = 0;
  const chunks = [];
  do {
    let part;
    for (let attempt = 0; ; attempt++) {
      try {
        part = await fetchOriginalRange(url, offset, total, etag);
        break;
      } catch (error) {
        if (attempt >= 2) {
          const link = url.search || url.hash ? '' : ` Original: ${url.href}`;
          throw new Error(`Original download stopped at byte ${offset}. Download the published original again without regenerating.${link}`, { cause: error });
        }
      }
    }
    total = part.total;
    etag ??= part.etag;
    chunks.push(part.bytes);
    offset += part.bytes.length;
  } while (offset < total);
  return Buffer.concat(chunks, total);
}
