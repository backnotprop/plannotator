/**
 * An embedded file that build/compress-embedded.ts stored zstd-compressed: its
 * plain bytes, decompressed off the main thread. Callers read once and keep
 * the result for the life of the process (a fixed set, nothing to evict).
 */
export async function readEmbeddedZstd(module: Promise<{ default: unknown }>): Promise<Buffer> {
  const path = (await module).default;
  if (typeof path !== "string") throw new Error("not an embedded file");
  return Bun.zstdDecompress(await Bun.file(path).bytes());
}
