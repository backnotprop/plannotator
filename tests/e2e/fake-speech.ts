/** Dictation in a browser test with no microphone and no speech service: every take reads "the support team". */
import { expect, type Locator, type Page } from './inbox-test';

/** An answer field's mic (FieldVoice.tsx): drawn in the field's own box, right after it. */
export const micOf = (field: Locator) => field.locator('xpath=..').locator('[data-field-voice-mic] [data-voice-mic]');

// A synthetic MediaStream, never a real microphone. Only the speech service is stubbed;
// question picks, guide annotations, machine forwarding and Send use the real packed app.
export async function fakeSpeech(page: Page) {
  await page.addInitScript(() => {
    // A frame with no secure origin of its own (an agent's page in a message) has none to stub.
    if (typeof MediaDevices === 'undefined') return;
    Object.defineProperty(MediaDevices.prototype, 'getUserMedia', { value: async () => {
      const audio = new AudioContext();
      const tone = audio.createOscillator();
      const gain = audio.createGain(); gain.gain.value = 0.3;
      const output = audio.createMediaStreamDestination();
      tone.connect(gain).connect(output); tone.start(); await audio.resume();
      return output.stream;
    } });
  });
  await page.route('**/voice/status*', r => r.fulfill({ json: { state: 'ready', plan: 'plus' } }));
  let release = () => {};
  let settled: Promise<void> = Promise.resolve();
  let arrived = () => {};
  await page.route('**/voice/transcribe*', async r => {
    const gate = new Promise<void>(resolve => { release = resolve; });
    settled = gate.then(() => r.fulfill({ json: { text: 'the support team' } })).catch(() => {});
    arrived(); await settled;
  });
  async function take(field: Locator) {
    // Tab reaches the mic right after the field. Space activates the existing keyboard path; a second Space stops the
    // take.
    await field.focus();
    const mic = micOf(field);
    await field.press('Tab'); await expect(mic).toBeFocused(); await mic.press('Space');
    await expect(mic).toHaveAttribute('data-state', 'live');
    await expect(page.locator('.ib-field-voice .ib-vbars > [data-v]').first()).toBeVisible();
    const request = new Promise<void>(resolve => { arrived = resolve; });
    await mic.press('Space'); await request;
  }
  return { take, finish: async () => { release(); await settled; } };
}
