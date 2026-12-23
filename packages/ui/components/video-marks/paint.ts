import type { InboxVideoMark } from '@plannotator/core/inbox-types';

/**
 * The frame with the mark drawn on it, for a reader that cannot watch the film (an agent): the line, or the bubble
 * at the pin's point. The frame as it was when it cannot be drawn.
 */
export async function paintVideoMark(frame: Blob, mark: InboxVideoMark, color: string): Promise<Blob> {
  try {
    const image = await createImageBitmap(frame);
    const canvas = document.createElement('canvas');
    canvas.width = image.width;
    canvas.height = image.height;
    const context = canvas.getContext('2d');
    if (!context) return frame;
    context.drawImage(image, 0, 0);
    image.close();
    // A color the canvas cannot read leaves the one set before it.
    const paint = (name: 'strokeStyle' | 'fillStyle') => {
      context[name] = '#e5484d';
      context[name] = color;
    };
    const unit = Math.max(1, canvas.width / 960);
    context.lineCap = 'round';
    context.lineJoin = 'round';
    if (mark.shape === 'path') {
      const walk = () => {
        context.beginPath();
        for (let i = 0; i + 1 < mark.points.length; i += 2) {
          const x = mark.points[i]! * canvas.width;
          const y = mark.points[i + 1]! * canvas.height;
          if (i === 0) context.moveTo(x, y);
          else context.lineTo(x, y);
        }
        context.stroke();
      };
      context.strokeStyle = 'rgba(0, 0, 0, 0.45)';
      context.lineWidth = 6 * unit;
      walk();
      paint('strokeStyle');
      context.lineWidth = 4 * unit;
      walk();
    } else {
      const size = 28 * unit;
      context.beginPath();
      context.roundRect(mark.x * canvas.width, mark.y * canvas.height - size, size, size, [size / 2, size / 2, size / 2, 0]);
      paint('fillStyle');
      context.fill();
      context.strokeStyle = '#fff';
      context.lineWidth = 2 * unit;
      context.stroke();
    }
    return await new Promise((resolve) => canvas.toBlob((blob) => resolve(blob ?? frame), 'image/jpeg', 0.85));
  } catch {
    return frame;
  }
}
