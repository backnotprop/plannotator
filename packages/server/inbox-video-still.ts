import { childPath } from "@plannotator/shared/child-env";
import type { FileHandle } from "node:fs/promises";
import { createConcurrencyLimiter } from "@plannotator/shared/review-image";

// A small first frame for Mini. The decoder is optional. It receives the already
// checked descriptor as stdin and may only read a pipe, never a path or a URL.
const decode = createConcurrencyLimiter(2);
const frames = new Map<string, Promise<Uint8Array<ArrayBuffer> | null>>();

async function firstFrame(file: FileHandle) {
  const executable = Bun.which("ffmpeg", { PATH: childPath() });
  if (!executable) return null;
  const child = Bun.spawn([
    executable, "-nostdin", "-loglevel", "error", "-protocol_whitelist", "pipe",
    "-threads", "1", "-i", "pipe:0", "-frames:v", "1", "-an", "-sn",
    "-vf", "scale=128:128:force_original_aspect_ratio=decrease", "-threads", "1",
    "-f", "image2pipe", "-c:v", "mjpeg", "pipe:1",
  ], { stdin: file.fd, stdout: "pipe", stderr: "ignore", windowsHide: true, env: { PATH: childPath() } });
  const timer = setTimeout(() => child.kill(9), 3000);
  try {
    const [bytes, code] = await Promise.all([new Response(child.stdout).bytes(), child.exited]);
    return code === 0 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes.length <= 65536 ? bytes : null;
  } finally {
    clearTimeout(timer);
  }
}

/** The caller owns the open descriptor through the end of this read. */
export async function inboxVideoStill(file: FileHandle, key: string, signal: AbortSignal) {
  let task = frames.get(key);
  if (!task) {
    task = decode(() => firstFrame(file), signal);
    frames.set(key, task);
    if (frames.size > 128) frames.delete(frames.keys().next().value!);
  }
  try {
    return await task;
  } catch {
    if (frames.get(key) === task) frames.delete(key);
    return null;
  }
}
