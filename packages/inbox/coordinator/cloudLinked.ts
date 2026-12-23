/** The welcome's cloud line reads which cloud accounts are linked; the window holds the answer, so the line is there from the card's first frame. */
import type { InboxCloudLinked } from '@plannotator/core/inbox-cloud-accounts';
import { get } from '../api';
import { hasMachineMark, inboxUrl } from '../inboxUrl';

export const cloudLinkedUrl = (machine: string | null) => inboxUrl('/cloud-accounts/linked', undefined, machine);
/** Whether there is anything to read: cloud agents on, and the coordinator's computer able to say. */
export const cloudReachable = (on: boolean, machine: string | null) => on && (!machine || hasMachineMark(machine, 'cloud-linked'));

const held = new Map<string, InboxCloudLinked['linked'] | null>();
export const heldCloudLinked = (url: string) => held.get(url);
/** One read, held. A failure holds null: the line is not drawn, as before. */
export const readCloudLinked = (url: string): Promise<InboxCloudLinked['linked'] | null> =>
  get<InboxCloudLinked>(url).then(({ linked }) => linked, () => null).then((linked) => (held.set(url, linked), linked));
