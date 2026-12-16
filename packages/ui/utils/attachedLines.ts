import { attachedFileLines } from '@plannotator/core/question-block';
import type { ImageAttachment } from '../types';

export function attachedLines(images: readonly ImageAttachment[] | undefined): string {
  return attachedFileLines(images);
}
