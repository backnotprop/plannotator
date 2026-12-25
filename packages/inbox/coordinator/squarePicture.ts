export const PICTURE_SIDE = 192;
const FILE_MAX_BYTES = 40 * 1024 * 1024;

export class PictureRefused extends Error {
  override name = 'Error';
}

const blobOf = (canvas: HTMLCanvasElement, type: string) => new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, 0.9));

const dataUrlOf = (blob: Blob) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new PictureRefused('That picture could not be read.'));
    reader.readAsDataURL(blob);
  });

export function squareCrop(width: number, height: number): { x: number; y: number; side: number } {
  const side = Math.min(width, height);
  return { x: (width - side) / 2, y: (height - side) / 2, side };
}

export async function squarePicture(file: Blob): Promise<string> {
  if (file.size > FILE_MAX_BYTES) throw new PictureRefused('Picture: at most 40 MB.');
  if (file.type && !file.type.startsWith('image/')) throw new PictureRefused('That file is not a picture.');
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    try {
      await img.decode();
    } catch {
      throw new PictureRefused('That picture could not be read.');
    }
    const canvas = document.createElement('canvas');
    canvas.width = PICTURE_SIDE;
    canvas.height = PICTURE_SIDE;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new PictureRefused('That picture could not be read.');
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    if (img.naturalWidth > 0 && img.naturalHeight > 0) {
      const { x, y, side } = squareCrop(img.naturalWidth, img.naturalHeight);
      ctx.drawImage(img, x, y, side, side, 0, 0, PICTURE_SIDE, PICTURE_SIDE);
    } else {
      ctx.drawImage(img, 0, 0, PICTURE_SIDE, PICTURE_SIDE);
    }
    let blob: Blob | null;
    try {
      const webp = await blobOf(canvas, 'image/webp');
      blob = webp?.type === 'image/webp' ? webp : await blobOf(canvas, 'image/png');
    } catch {
      throw new PictureRefused('That picture could not be read.');
    }
    if (!blob) throw new PictureRefused('That picture could not be read.');
    return await dataUrlOf(blob);
  } finally {
    URL.revokeObjectURL(url);
  }
}

export function pickPictureFile(onPicked: (file: File) => void): void {
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = 'image/*';
  input.hidden = true;
  input.addEventListener('cancel', () => input.remove());
  input.onchange = () => {
    const file = input.files?.[0];
    input.remove();
    if (file) onPicked(file);
  };
  document.body.appendChild(input);
  input.click();
}
