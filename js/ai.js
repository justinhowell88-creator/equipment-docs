// Reads equipment photos with Claude: suggests the equipment type, and reads the
// serial number and TSA barcode number. Runs only with signal; otherwise items wait in a queue.

export const TYPES = ['CT', 'AIT', 'ETD', 'WTMD', 'CAT', 'BLS', 'AT X-ray', 'EMD', 'Other'];
export const MODEL = 'claude-opus-5-5';

let sdkPromise;
function loadSdk() {
  // Bundled copy of @anthropic-ai/sdk 1.14.0 (see vendor/). Loaded only when needed.
  if (!sdkPromise) sdkPromise = import('../vendor/anthropic-sdk-1.14.0.mjs').then((m) => m.Anthropic);
  return sdkPromise;
}

// Smaller copy of a photo for the AI (keeps uploads quick on weak signal).
export async function toBase64Jpeg(blob, maxSide = 1280, quality = 0.8) {
  const bmp = await createImageBitmap(blob);
  const scale = Math.min(1, maxSide / Math.max(bmp.width, bmp.height));
  const c = document.createElement('canvas');
  c.width = Math.round(bmp.width * scale);
  c.height = Math.round(bmp.height * scale);
  c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
  bmp.close && bmp.close();
  const url = c.toDataURL('image/jpeg', quality);
  return url.slice(url.indexOf(',') + 1);
}

const SCHEMA = {
  type: 'object',
  properties: {
    type: { type: 'string', enum: TYPES },
    type_other: { type: 'string', description: 'If type is Other, a short name for the equipment; else empty.' },
    serial: { type: 'string', description: 'Manufacturer serial number exactly as printed, or empty if not readable.' },
    barcode: { type: 'string', description: 'TSA property / asset barcode number exactly as printed under the barcode, or empty.' },
    confidence: { type: 'string', enum: ['high', 'medium', 'low'] },
    notes: { type: 'string', description: 'One short sentence on anything unclear (glare, cut-off label), or empty.' },
  },
  required: ['type', 'type_other', 'serial', 'barcode', 'confidence', 'notes'],
  additionalProperties: false,
};

const SYSTEM = `You help a field technician document TSA airport checkpoint security equipment from phone photos.
Equipment types: CT (computed tomography checked-bag/carry-on scanner), AIT (advanced imaging technology body scanner), ETD (explosives trace detector, desktop unit), WTMD (walk-through metal detector archway), CAT (credential authentication technology ID reader), BLS (bottled liquid scanner), AT X-ray (advanced technology 2D x-ray), EMD (enhanced metal detector / hand wand), Other.
From the photos, pick the type, read the manufacturer serial number from the data plate or serial label (it may be on any of the photos; check every one), and read the TSA property barcode number (the digits printed with the barcode sticker).
Copy numbers character for character. If a value is not legible, return an empty string rather than guessing.`;

/**
 * @param {Blob[]} photos up to 6 photos of one unit
 * @param {{apiKey:string, hints:string[]}} opts
 * @returns {Promise<{type,type_other,serial,barcode,confidence,notes}>}
 */
export async function readEquipment(photos, { apiKey, hints = [] }) {
  if (!apiKey) throw new Error('Add your Claude API key in Settings to turn on AI reading.');
  const Anthropic = await loadSdk();
  const client = new Anthropic({ apiKey, dangerouslyAllowBrowser: true, maxRetries: 2 });

  const images = await Promise.all(photos.slice(0, 6).map(async (b) => ({
    type: 'image',
    source: { type: 'base64', media_type: 'image/jpeg', data: await toBase64Jpeg(b) },
  })));
  const hintText = hints.length
    ? `\n\nCorrections this technician made before (use them when the same unit or model appears):\n- ${hints.join('\n- ')}`
    : '';

  const response = await client.beta.messages.create({
    model: MODEL,
    max_tokens: 16000,
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default',
    output_config: { effort: 'medium', format: { type: 'json_schema', schema: SCHEMA } },
    system: SYSTEM,
    messages: [{ role: 'user', content: [...images, { type: 'text', text: 'Identify this unit.' + hintText }] }],
  });

  if (response.stop_reason === 'refusal') throw new Error('The AI could not read these photos. Fill in the fields by hand.');
  if (response.stop_reason === 'max_tokens') throw new Error('The AI reply was cut off. Try again.');
  const text = response.content.filter((b) => b.type === 'text').map((b) => b.text).join('');
  return JSON.parse(text);
}

export function friendlyError(err) {
  const status = err && err.status;
  if (status === 401) return 'Your Claude API key was rejected. Check it in Settings.';
  if (status === 429) return 'The AI is busy (rate limit). It will try again later.';
  if (status === 400) return 'The AI could not use these photos (' + (err.message || 'bad request') + ').';
  if (!navigator.onLine) return 'No signal. The AI will read this when signal returns.';
  return (err && err.message) || 'AI reading failed.';
}
