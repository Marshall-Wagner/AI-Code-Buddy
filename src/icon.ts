/**
 * The robot-head icon: presets that differ in the eyes, or the user's own image.
 * The activity bar shows icons as a single-colour shape (only the outline and filled parts count).
 */

export const ICON_PRESETS = [
  { id: 'regular', label: 'Regular' },
  { id: 'small', label: 'Small eyes' },
  { id: 'medium', label: 'Medium eyes' },
  { id: 'round', label: 'Round eyes' },
  { id: 'tall', label: 'Tall oval eyes' },
  { id: 'pacman', label: 'Pac-Man eyes' },
] as const;

export type IconPreset = (typeof ICON_PRESETS)[number]['id'];
export type IconChoice = IconPreset | 'custom';

export function parseIconChoice(v: unknown): IconChoice {
  return v === 'custom' || ICON_PRESETS.some((p) => p.id === v) ? (v as IconChoice) : 'regular';
}

const n = (v: number) => String(Math.round(v * 100) / 100);

/** One eye centred on (cx, cy). */
function eye(preset: IconPreset, cx: number, cy: number): string {
  const dot = (r: number) => `<circle cx="${n(cx)}" cy="${n(cy)}" r="${r}" fill="currentColor" stroke="none"/>`;
  switch (preset) {
    case 'small':
      return dot(1.05);
    case 'medium':
      return dot(2.2);
    case 'round':
      // Wide-open circles: a ring with a pupil.
      return `<circle cx="${n(cx)}" cy="${n(cy)}" r="2.5" stroke-width="1.3"/>${dot(1.15)}`;
    case 'tall':
      return `<ellipse cx="${n(cx)}" cy="${n(cy)}" rx="1.3" ry="2.8" fill="currentColor" stroke="none"/>`;
    case 'pacman': {
      // A disc with a wedge cut out, mouth to the right.
      const r = 2.5;
      const a = (35 * Math.PI) / 180;
      const dx = r * Math.cos(a);
      const dy = r * Math.sin(a);
      return `<path d="M${n(cx)} ${n(cy)}L${n(cx + dx)} ${n(cy - dy)}A${r} ${r} 0 1 0 ${n(cx + dx)} ${n(cy + dy)}Z" fill="currentColor" stroke="none"/>`;
    }
    case 'regular':
    default:
      return dot(1.65);
  }
}

/**
 * The robot head with the chosen eyes, as a complete SVG document. It fills the whole 24×24 box
 * (antenna knob at the top edge, ears at the sides) so it is as large as other activity-bar icons.
 */
export function robotIconSvg(preset: IconPreset, size = 24): string {
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">` +
    '<rect x="3" y="6" width="18" height="15.2" rx="3.6"/>' +
    '<path d="M12 3.7V6"/>' +
    '<circle cx="12" cy="2.3" r="1.4"/>' +
    eye(preset, 8.6, 13.6) +
    eye(preset, 15.4, 13.6) +
    '<path d="M1.1 11.3v5.2M22.9 11.3v5.2"/>' +
    '</svg>'
  );
}

export const CUSTOM_ICON_TYPES: Record<string, string> = {
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
};

export const MAX_CUSTOM_ICON_BYTES = 512 * 1024;

/** The activity-bar icon file for a custom image: SVGs are used as they are, other images are wrapped in an SVG. */
export function customIconSvg(data: Buffer, ext: string): string {
  const mime = CUSTOM_ICON_TYPES[ext.toLowerCase()];
  if (!mime) throw new Error('Use an SVG, PNG, WebP, GIF or JPEG image.');
  if (data.length > MAX_CUSTOM_ICON_BYTES) throw new Error('The image is larger than 512 KB. Use a smaller image (24×24 to 128×128 pixels is plenty).');
  if (mime === 'image/svg+xml') {
    const text = data.toString('utf8');
    if (!/<svg[\s>]/i.test(text)) throw new Error('This file is not an SVG image.');
    return text;
  }
  const href = `data:${mime};base64,${data.toString('base64')}`;
  return (
    '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="24" height="24" viewBox="0 0 24 24">' +
    `<image width="24" height="24" preserveAspectRatio="xMidYMid meet" href="${href}" xlink:href="${href}"/>` +
    '</svg>'
  );
}

export function dataUrl(data: Buffer, ext: string): string {
  return `data:${CUSTOM_ICON_TYPES[ext.toLowerCase()] ?? 'application/octet-stream'};base64,${data.toString('base64')}`;
}
