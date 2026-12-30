/**
 * A look an `until` loop may ask for as often as it likes: the clock jumps once a second. Jumping at every look (25 ms)
 * makes each check the engine keeps for 30 s due again at once, and each starts a process: 349 of them froze a Mac.
 */
export function pacedLook(clock: { ahead: number }, look: () => void): () => void {
  let jumpedAt = 0;
  return () => {
    if (Date.now() - jumpedAt >= 1_000) {
      jumpedAt = Date.now();
      clock.ahead += 31_000;
    }
    look();
  };
}
