import { inboxCardPriorityOf, type InboxCardPriority, type InboxCardWire } from '@plannotator/core/inbox-types';
import { inboxApi } from '../api';
import { hostLabel } from '../compose/model';
import { newUuid } from '../uuid';
import { cardTryRefused, runCardTry } from './cardTry';
import { cardMessageBody, messageKey } from './model';
import type { NewCardInput } from './NewCardDialog';

type Target = NonNullable<NewCardInput['to']>;
type CreateBody = Parameters<typeof inboxApi.createCard>[0];
type Send = { to: Target; body: string; thread: string | null };

/** Where a create try is meant to land: its project, or the thread that makes the project (a folder the Inbox has not seen). */
type Destination = { kind: 'project'; id: string | null } | { kind: 'thread'; session: string };

function destinationOf(input: NewCardInput): Destination {
  if (input.mode === 'send' && input.to) return input.to.project.id ? { kind: 'project', id: input.to.project.id } : { kind: 'thread', session: input.to.session };
  return { kind: 'project', id: input.project };
}

function sameDestination(a: Destination, b: Destination): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind === 'project' && b.kind === 'project') return a.id === b.id;
  return a.kind === 'thread' && b.kind === 'thread' && a.session === b.session;
}

/**
 * One New card dialog's writes: make the card once, then bring it to what the dialog says and send it. A retry
 * finishes the previous write before acting on changed fields, so a lost answer never makes a second card, a
 * second thread, or a second send.
 *
 * - The first attempt's fields and key are kept until the card exists; a lost answer is replayed exactly (its
 *   `idempotency_key` and payload), even when the form changed since. The fields the dialog says now are then
 *   applied to that same card. A create the Inbox refused made nothing, so the next attempt uses the form as it is.
 * - A new folder needs its thread first; that thread's id is what the card is made with. Choosing another project
 *   later, while that thread (or a send) exists, never drops the card or starts a second thread: the card stays,
 *   and the answer names the agent the card was actually sent to.
 * - A card the dialog made that has not been sent is dropped only when the person picks another project, so two
 *   live cards never stand; the same attempt then makes it where they chose. Once it is sent, nothing moves it.
 * - Priority is part of the create body. A card that already has it writes nothing, so a card made with High has
 *   no separate priority entry. Only a change made after a lost answer is reconciled, on that same card.
 *
 * `finish` calls are serialized: a second submit (a dialog reopened while the first answer is held) finishes
 * after the first, never beside it.
 */
export class NewCardAttempt {
  card: InboxCardWire | null = null;
  private readonly key = newUuid();
  private readonly createTry = { current: null as CreateBody | null };
  private createTarget: Destination | null = null;
  private from: NewCardInput | null = null;
  private send: Send | null = null;
  // A new folder's first fields: its thread names the card, so the thread start keeps them even if the form changed.
  private folderInput: NewCardInput | null = null;
  private running: Promise<unknown> = Promise.resolve();
  private inFlight = 0;

  /** A write of this dialog may still land (a create, a send or a priority not answered): a reopened dialog keeps the same attempt. */
  get pending(): boolean {
    return this.inFlight > 0 || this.createTry.current !== null || (this.send !== null && !this.card?.sent);
  }

  /** The card is already on its way to an agent (a send started or confirmed): nothing but its priority changes now. */
  get decided(): boolean {
    return this.send !== null || !!this.card?.sent;
  }

  /** The agent the card was actually sent to, as the window names one; the one it is being sent to while the answer is held; null before either. */
  get destination(): string | null {
    const sent = this.card?.sent?.to;
    if (sent) return sent.kind === 'agent' ? (sent.name ?? (sent.host ? hostLabel(sent.host) : null)) : null;
    return this.send ? hostLabel(this.send.to.host, this.send.to.runtime) : null;
  }

  /**
   * What a dialog reopened on this attempt shows, read-only: the card it made, or the fields its first try holds
   * before the card exists (the form cannot change either). Null before any submit.
   */
  get lockedCard(): { title: string; notes: string | null; priority: InboxCardPriority | null } | null {
    if (this.card) return { title: this.card.title, notes: this.card.notes ?? null, priority: inboxCardPriorityOf(this.card) };
    const first = this.from ?? this.folderInput ?? this.createTry.current;
    return first ? { title: first.title, notes: first.notes ?? null, priority: first.priority ?? null } : null;
  }

  /** The card, made once and brought to what the dialog says now. Serialized with any write still in flight. */
  finish(input: NewCardInput): Promise<InboxCardWire> {
    this.inFlight += 1;
    const run = this.running.then(() => this.runFinish(input), () => this.runFinish(input));
    this.running = run.catch(() => undefined).then(() => {
      this.inFlight -= 1;
    });
    return run;
  }

  private async runFinish(input: NewCardInput): Promise<InboxCardWire> {
    // An unanswered link, priority or send write may have landed. Read the actual card before moving, resending or editing it.
    if (this.card) this.card = (await inboxApi.card(this.card.id)).card;
    if (!this.card) await this.make(input);

    // The person chose another project before anything was sent: that card goes (their own drop, kept in Dropped) and
    // this dialog makes it where they chose. A card with a thread, or a send under way, stays: it may be the card the
    // thread already holds, so a retry reconciles it instead of making a second one.
    if (this.card && !this.mustFinishSend && this.card.project_id !== projectOf(input)) {
      if (this.card.column !== 'dropped') this.card = (await inboxApi.moveCard(this.card.id, { op: 'drop', reason: 'Made again in another project' })).card;
      this.card = null;
      this.from = null;
    }
    if (!this.card) await this.make(input);

    // A confirmed send is final: the destination picked since is not what happened, so nothing here moves, resends or
    // edits the card. Its priority alone is reconciled, which is safe on the same card.
    if (!this.card!.sent) {
      if (!this.send) {
        const card = this.card!;
        if (card.title !== input.title || (card.notes ?? null) !== input.notes) {
          this.card = (await inboxApi.editCard(card.id, { op: 'edit', title: input.title, notes: input.notes })).card;
        }
        for (const ref of input.refs) {
          if (!this.from?.refs.includes(ref)) this.card = (await inboxApi.editCard(card.id, { op: 'link', ref })).card;
        }
        if ((this.card!.initiative ?? null) !== input.initiative) this.card = (await inboxApi.setCardInitiative(card.id, input.initiative)).card;
        if (input.mode === 'backlog' && this.card!.column !== 'backlog') {
          this.card = (await inboxApi.moveCard(card.id, { op: 'move', column: 'backlog' })).card;
        }
        if (input.mode === 'send' && input.to) this.send = { to: input.to, body: cardMessageBody(this.card!.title, this.card!.notes, card.id), thread: null };
      }
      if (this.send) {
        const thread = await this.start(this.send);
        this.card = (await inboxApi.editCard(this.card!.id, { op: 'send', thread_id: thread })).card;
      }
    }
    await this.reconcilePriority(input);
    return this.card!;
  }

  private get mustFinishSend(): boolean {
    return this.send !== null || !!this.card?.sent || !!this.createTry.current?.thread_id;
  }

  private async start(send: Send): Promise<string> {
    if (send.thread) return send.thread;
    const { to, body } = send;
    try {
      const started = await inboxApi.startThread({ to: { host: to.host, session: to.session }, body, idempotency_key: messageKey(this.key, to.session, body) });
      return (send.thread = started.thread_id);
    } catch (cause) {
      // The Inbox refused it and made nothing: the next attempt starts the thread it has now, not this one.
      if (cardTryRefused(cause)) {
        this.send = null;
        this.folderInput = null;
      }
      throw cause;
    }
  }

  /** Make the card once. The try kept by a lost answer is replayed as it was; a refusal was forgotten (cardTry.ts). */
  private async make(input: NewCardInput): Promise<void> {
    const wanted = destinationOf(input);
    const pending = this.createTry.current;
    if (pending && !pending.thread_id && this.createTarget && !sameDestination(this.createTarget, wanted)) {
      // The answer was lost and the person chose another project since. Look for the card that try made, by its key,
      // before replaying it: a try that never reached the server is not made in the old project only to be dropped.
      const found = await this.madeCard();
      if (found) {
        this.card = found;
        this.createTry.current = null;
        this.createTarget = null;
        return;
      }
      // Nothing was written: forget that try (its fields are kept in `from` for the card made now).
      this.createTry.current = null;
      this.createTarget = null;
    }
    if (!this.createTry.current && !this.send && input.mode === 'send' && input.to && !input.to.project.id) {
      this.folderInput = input;
      this.send = { to: input.to, body: cardMessageBody(input.title, input.notes, null), thread: null };
    }
    if (!this.createTry.current) {
      // The first attempt's fields if its thread start is uncertain; after a definitive refusal, the next create uses
      // the form as it is now (e.g. an invalid link taken out).
      const original = this.folderInput ?? input;
      const thread = this.send ? await this.start(this.send) : null;
      this.folderInput = null;
      this.from = original;
      this.createTarget = wanted;
      this.createTry.current = {
        ...(thread ? { thread_id: thread } : { project: original.mode === 'send' ? original.to?.project.id : original.project, column: 'backlog' }),
        title: original.title, notes: original.notes, refs: original.refs, initiative: original.initiative,
        priority: original.priority, idempotency_key: newUuid(),
      };
    }
    const body = this.createTry.current;
    this.card = await runCardTry(this.createTry, async () => (await inboxApi.createCard(body)).card);
    this.createTry.current = null;
    this.createTarget = null;
  }

  /** The card a lost create answer made, read by its key: null when that attempt never reached the server. */
  private async madeCard(): Promise<InboxCardWire | null> {
    const key = this.createTry.current?.idempotency_key;
    if (!key) return null;
    const { cards } = await inboxApi.cards();
    return cards.find((card) => card.idempotency_key === key) ?? null;
  }

  /** The priority the form says now, on the card the dialog made. A card made with it writes nothing (no extra history line). */
  private async reconcilePriority(input: NewCardInput): Promise<void> {
    if (!this.card || inboxCardPriorityOf(this.card) === input.priority) return;
    try {
      this.card = (await inboxApi.moveCard(this.card.id, { op: 'priority', priority: input.priority })).card;
    } catch (cause) {
      const why = cause instanceof Error ? cause.message : 'Try again.';
      throw new Error(`The card was made, but its priority could not be confirmed. ${why}`);
    }
  }
}

function projectOf(input: NewCardInput): string | null {
  return input.mode === 'send' && input.to ? input.to.project.id : input.project;
}
