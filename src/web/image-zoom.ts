export interface Point { x: number; y: number }
export interface Size { width: number; height: number }
export interface ImageTransform extends Point { scale: number }
export interface ImageGeometry { image: Size; viewport: Size }
export interface GalleryImage { src: string; alt?: string }

export const MIN_ZOOM = 0.25;
export const MAX_ZOOM = 8;
export const FIT_ZOOM_THRESHOLD = 1.01;

export function resetZoom(): ImageTransform {
  return { scale: 1, x: 0, y: 0 };
}

export function fitImage(natural: Size, viewport: Size): Size {
  if (natural.width <= 0 || natural.height <= 0 || viewport.width <= 0 || viewport.height <= 0)
    return { width: 0, height: 0 };
  const scale = Math.min(1, viewport.width / natural.width, viewport.height / natural.height);
  return { width: natural.width * scale, height: natural.height * scale };
}

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(value, max));

export function clampPan(transform: ImageTransform, { image, viewport }: ImageGeometry): ImageTransform {
  const x = Math.max(0, (image.width * transform.scale - viewport.width) / 2);
  const y = Math.max(0, (image.height * transform.scale - viewport.height) / 2);
  return { scale: transform.scale, x: x ? clamp(transform.x, -x, x) : 0, y: y ? clamp(transform.y, -y, y) : 0 };
}

/** Points are relative to the viewport center; a second point lets a pinch midpoint also pan. */
export function zoomAtPoint(transform: ImageTransform, zoom: number, from: Point, geometry: ImageGeometry, to = from): ImageTransform {
  const scale = clamp(zoom, MIN_ZOOM, MAX_ZOOM);
  const ratio = scale / transform.scale;
  return clampPan({ scale, x: to.x + (transform.x - from.x) * ratio, y: to.y + (transform.y - from.y) * ratio }, geometry);
}
