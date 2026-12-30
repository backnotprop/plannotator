/**
 * The event log of an Inbox for tests/e2e/inbox-list-default.spec.ts (run with bun, before the Inbox starts):
 *   bun tests/e2e/inbox-list-default-seed.ts <data dir> <projects dir> main|other
 * "main": 40 made-up threads over twelve days in two projects, some in every group, two in Priority, three done.
 * "other": a second computer's three threads. Prints the thread ids by subject as JSON.
 */
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { InboxStore } from '../../packages/shared/inbox/store';

const [dataDir, src, mode] = process.argv.slice(2) as [string, string, string];
if (!dataDir || !src || (mode !== 'main' && mode !== 'other')) throw new Error('usage: inbox-list-default-seed.ts <data dir> <projects dir> main|other');

type Kind = 'quiet' | 'new' | 'waiting' | 'read-waiting' | 'holding' | 'stopped' | 'sent' | 'done';
type Seed = [hours: number, host: 'claude-code' | 'codex' | 'pi', kind: Kind, subject: string, body: string, ask?: string];
const MAIN: Seed[] = [
  [290, 'claude-code', 'quiet', 'Coupon codes with spaces', 'Codes are trimmed before the lookup now. The two reported ones work.'],
  [268, 'codex', 'done', 'Old tax tables removed', 'The 2024 tables are gone, and nothing read them any more.'],
  [246, 'pi', 'quiet', 'Wishlist share links', 'Share links open for signed-out visitors.'],
  [222, 'claude-code', 'read-waiting', 'Guest checkout: keep the account prompt?', 'About 1 in 9 guests leave at the account prompt.', 'Keep asking guests to make an account?|Ask after the order|Never ask'],
  [218, 'codex', 'quiet', 'Size chart on phones', 'The chart scrolls sideways inside its own box now.'],
  [199, 'pi', 'done', 'Image alt texts', 'All 312 product pictures have one.'],
  [176, 'claude-code', 'quiet', 'Return labels for Canada', 'Canada Post labels print in the right size.'],
  [170, 'codex', 'sent', 'Which carriers show live tracking', 'UPS and DHL send updates. For the others we would have to ask every hour.'],
  [151, 'claude-code', 'quiet', 'Slow category page', 'The page loads in 0.6 seconds. It was 2.1.'],
  [146, 'pi', 'quiet', 'Broken link in the order mail', 'The link points to the order again.'],
  [128, 'codex', 'read-waiting', 'Free shipping line in the cart', 'The cart can say how much is missing for free shipping.', 'Where should the free shipping line go?|Above the total|Under the button'],
  [122, 'claude-code', 'quiet', 'Stock count after a return', 'A returned item goes back into stock when it is scanned.'],
  [101, 'pi', 'quiet', 'Fonts on the invoice', 'The invoice uses the shop font now.'],
  [97, 'codex', 'quiet', 'Search ignores plurals', '"Lamps" and "lamp" give the same results.'],
  [79, 'claude-code', 'stopped', 'Refunds over $500', 'The refund job is done, but large refunds need a rule I should not make up.', 'Who approves a refund over $500?|A person, every time|Nobody, under $1,000'],
  [77, 'pi', 'quiet', 'Cookie banner in German', 'The German text fits on one line.'],
  [74, 'codex', 'quiet', 'Address check for Ireland', 'Eircodes pass the check.'],
  [54, 'claude-code', 'read-waiting', 'Gift cards: expiry date', 'Some states do not allow an expiry date under five years.', 'Should gift cards expire?|After five years|Never'],
  [52, 'codex', 'quiet', 'Product feed for Google', 'The feed has all 1,204 products and no errors.'],
  [50, 'pi', 'sent', 'Checkout copy, second round', 'Three shorter versions of the payment step are below.'],
  [47, 'claude-code', 'done', 'Nightly export finished', 'The export ran in 4 minutes.'],
  [31, 'codex', 'holding', 'One price list or two', 'The price page and the feed read different lists.', 'Keep one price list, or one per country?|One list|One per country'],
  [29, 'pi', 'quiet', 'Test orders cleaned up', '86 test orders are gone from the reports.'],
  [28, 'claude-code', 'new', 'Abandoned cart mail, first numbers', 'The mail went to 410 people, and 37 came back to pay.'],
  [27, 'codex', 'quiet', 'Webhook retries', 'A failed webhook is tried again for a day.'],
  [25, 'pi', 'new', 'Accessibility pass on the cart', 'Every control in the cart has a name now, and the order of Tab is right.'],
  [9, 'claude-code', 'quiet', 'Discount rounding', 'Discounts round to the cent, the same way as the bank.'],
  [8.2, 'codex', 'sent', 'Move the size picker up', 'I can move the size picker above the pictures on phones.'],
  [7.5, 'pi', 'waiting', 'Photos for the winter page', 'Two sets of photos fit the page.', 'Which photos for the winter page?|The studio set|The street set'],
  [6.8, 'claude-code', 'new', 'Order history loads faster', 'The page asks for ten orders at a time, so it opens in 0.3 seconds.'],
  [5.9, 'codex', 'quiet', 'Dependencies updated', 'Eleven packages are on their latest version, and all checks pass.'],
  [4.7, 'pi', 'new', 'Reviews import, first half', '5,100 of 10,300 reviews are in. The rest runs tonight.'],
  [3.9, 'claude-code', 'stopped', 'Payment key for the test shop', 'The new payment step is built. I have no key to try it with.', 'Which payment key may I use for tests?|The sandbox key|Make a new one'],
  [3.1, 'codex', 'quiet', 'Preview build is up', 'The preview shows the new header.'],
  [2.4, 'pi', 'new', 'Header on small phones', 'The logo no longer covers the menu at 320 pixels.'],
  [1.8, 'claude-code', 'holding', 'Loyalty points at checkout', 'Points can pay for a part of the order, or for all of it.', 'May points pay for a whole order?|Yes|Up to half'],
  [1.2, 'codex', 'new', 'Email templates share one layout', 'All nine mails use the same layout now.'],
  [0.7, 'pi', 'quiet', 'Lint warnings', 'No warnings are left.'],
  [0.4, 'claude-code', 'new', 'Shipping times on the product page', 'The page says when an order arrives, from the postcode.'],
  [0.1, 'codex', 'quiet', 'Checks passed on the header', 'All checks passed.'],
];
const OTHER: Seed[] = [
  [6, 'codex', 'quiet', 'Label printer driver', 'The driver is on its latest version.'],
  [3, 'claude-code', 'waiting', 'Warehouse map: which floor first', 'Both floors are measured.', 'Which floor should I draw first?|The ground floor|The first floor'],
  [2, 'pi', 'new', 'Packing times measured', 'A box takes 3 minutes on average.'],
];

let at = 0;
const store = InboxStore.open(dataDir, { now: () => new Date((at += 1_000)) });
const project = (name: string) => {
  const root = join(src, name);
  mkdirSync(root, { recursive: true });
  return store.ensureProject({ name, root }).id;
};
const names = mode === 'main' ? ['storefront', 'help-center'] : ['warehouse'];
const ids: Record<string, string> = {};
(mode === 'main' ? MAIN : OTHER).forEach(([hours, host, kind, subject, body, ask], i) => {
  at = Date.now() - hours * 3_600_000;
  const [question, a, b] = (ask ?? '').split('|');
  const cost = kind === 'stopped' ? ['Stopped: I cannot go on without this.'] : kind === 'holding' ? ['Holds up: the product feed; the price page.'] : [];
  const block = ask ? ['', '', ':::question', question, ...cost, '', `- [ ] ${a}`, `- [ ] ${b}`, ':::'].join('\n') : '';
  const sent = store.sendMessage({ project_id: project(names[i % 4 === 3 ? names.length - 1 : 0]!), author: { kind: 'agent', host, session: `ses_${host.replace(/-/g, '')}_${i}`, name: null }, subject, body: body + block }).message;
  ids[subject] = sent.thread_id;
  if (kind === 'quiet' || kind === 'read-waiting' || kind === 'sent' || kind === 'done') store.markSeen(sent.thread_id);
  if (kind === 'sent') store.sendReply(sent.id, { words: 'Yes, go ahead with that.', idempotency_key: `r-${i}` });
  if (kind === 'done') store.setDoneMark(sent.thread_id, { done: true, press: `p-${i}`, read_seq: null, undo: { mark: null, read: null, priority: null, snooze: null } });
});
if (mode === 'main') for (const subject of ['Refunds over $500', 'Reviews import, first half']) store.setPriority(ids[subject]!, true);
console.log(JSON.stringify(ids));
