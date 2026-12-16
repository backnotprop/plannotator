import {
  type KeyboardEvent,
  memo,
  type MouseEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { HostTitle } from "../HostTitle";
import { type SpaceLabels, type SpaceLabelsInput, spaceLabels } from "./labels";
import { SpaceFileIcon } from "./fileMarks";
import type { SpaceFileKind } from "./marks";
import { RefIcon, type SpaceFile, SpaceFileCard, type SpaceLinkProvider } from "./SpaceOverview";
import { SpaceText } from "./SpaceText";

export type SpaceThreadFilter = "all" | "questions" | "decisions";

/** Words, with parts that may break anywhere (an email, a URL). */
export type SpaceInline = string | readonly (string | { readonly text: string; readonly breakAll: true })[];

export interface SpaceAttachment {
  readonly key: string;
  /** The label, or the file's name. */
  readonly name: string;
  readonly path: string;
  readonly kind: SpaceFileKind;
  /** A picture or a video: its thumbnail (a video's poster), once the host can make one. */
  readonly picture?: { readonly src?: string | undefined; readonly video: boolean } | undefined;
}

export interface SpaceThreadChoice {
  readonly label: string;
  /** The asker's pick. */
  readonly recommended?: boolean | undefined;
}

export interface SpaceThreadQuestion {
  /** answered; asked (the viewer may not answer); open (the viewer may: the host's card). */
  readonly state: "answered" | "asked" | "open";
  readonly prompt: string;
  /** The host's rendering of the prompt (markdown); default the prompt as text. */
  readonly promptBody?: ReactNode | undefined;
  readonly choices: readonly (string | SpaceThreadChoice)[];
  /** The asker's note, shown under the choices while the viewer may not answer. */
  readonly note?: string | undefined;
  /** "You answered: Token. Keep it short". */
  readonly answer?: string | undefined;
  /** The host's answering card, drawn while `open`; until it loads, a placeholder. The host sends the answer. */
  readonly card?: ReactNode | undefined;
  /** Why the last answer did not send, under the card. */
  readonly error?: string | undefined;
}

export type SpaceThreadPart = { readonly key: string } & (
  | { readonly kind: "text"; readonly text: SpaceInline; readonly rich?: boolean | undefined }
  | { readonly kind: "done"; readonly text: SpaceInline }
  | {
      readonly kind: "message";
      readonly text: string;
      /** The host's rendering of the message (markdown); default the text. */
      readonly body?: ReactNode | undefined;
      readonly attachments?: readonly SpaceAttachment[] | undefined;
    }
  | { readonly kind: "files"; readonly heading: string; readonly files: readonly SpaceFile[] }
  | { readonly kind: "approved"; readonly text: string; readonly file?: SpaceFile | undefined }
  | {
      readonly kind: "ref";
      readonly link: {
        readonly url: string;
        readonly provider: SpaceLinkProvider | (string & {});
        readonly key: string;
        readonly title?: string | undefined;
      };
      readonly subtitle: string;
    }
  | {
      readonly kind: "question";
      readonly question: SpaceThreadQuestion;
      readonly attachments?: readonly SpaceAttachment[] | undefined;
    }
);

/** One author's run of items. */
export interface SpaceThreadGroup {
  readonly key: string;
  readonly avatar: ReactNode;
  readonly name: string;
  /** "10:40 AM". */
  readonly time: string;
  /** The first item's moment (ISO), for the time's datetime. */
  readonly at?: string | undefined;
  /** After the time: "step 5". */
  readonly extra?: string | undefined;
  /** A day label drawn above the group: "Today". */
  readonly day?: string | undefined;
  /** The "New" line sits above this group. */
  readonly firstNew?: boolean | undefined;
  readonly pending?: boolean | undefined;
  /** Drawn at once rather than when scrolled near (items the viewer has not seen). */
  readonly eager?: boolean | undefined;
  /** Written to data-seqs, for the host to find an item. */
  readonly seqs?: string | undefined;
  /** The space between parts: plain 2px, rich 6px (cards), asking 8px (a question). Default from the parts. */
  readonly density?: "plain" | "rich" | "asking" | undefined;
  readonly parts: readonly SpaceThreadPart[];
}

export interface SpaceThreadDecision {
  readonly id: string;
  readonly title: string;
  readonly chosen: string;
  readonly why?: string | undefined;
  readonly turnedDown?: string | undefined;
}

/** Where the composer's words live: the host's store, so they survive the tab closing, a reload, a failed send. */
export interface SpaceDraftStore {
  readonly get: () => string | undefined;
  readonly set: (text: string | undefined) => void;
  readonly subscribe: (listener: () => void) => () => void;
}

export interface SpaceComposer {
  readonly draft: SpaceDraftStore;
  /** Resolves to an error to show; the words come back into the field, ahead of anything typed since. */
  readonly onSend: (text: string) => Promise<string | undefined>;
  /** Default 20,000. */
  readonly maxLength?: number | undefined;
}

interface Opens {
  readonly onOpenFile: (path: string) => void;
  readonly onOpenAttachment: (key: string, from: HTMLElement) => void;
  readonly onOpenLink: ((url: string, event: MouseEvent<HTMLAnchorElement>) => void) | undefined;
}

const bottomSlackPx = 40;

const safeUrl = (url: string) => (/^https?:\/\//iu.test(url) ? url : undefined);

const touch = () => typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches;

const CheckMark = () => (
  <svg width="12" height="12" viewBox="0 0 12 12" className="pn-space-check" aria-hidden>
    <path
      d="M2.5 6.5L4.75 8.75L9.5 3.5"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
);

const Inline = ({ text, rich = false }: { text: SpaceInline; rich?: boolean }) =>
  typeof text === "string" ? (
    rich ? (
      <SpaceText text={text} />
    ) : (
      text
    )
  ) : (
    text.map((part, index) =>
      typeof part === "string" ? (
        <span key={index}>{part}</span>
      ) : (
        <span key={index} className="pn-space-break">
          {part.text}
        </span>
      ),
    )
  );

const Done = ({ children }: { children: ReactNode }) => (
  <p className="pn-space-th-done">
    <CheckMark />
    <span>{children}</span>
  </p>
);

const PlayMark = () => (
  <span className="pn-space-th-play">
    <span>
      <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
        <path d="M2.5 1.5v7l6-3.5z" fill="#fff" />
      </svg>
    </span>
  </span>
);

const Thumb = ({
  attachment,
  src,
  video,
  labels,
  onOpen,
}: {
  attachment: SpaceAttachment;
  src: string;
  video: boolean;
  labels: SpaceLabels;
  onOpen: (from: HTMLElement) => void;
}) => {
  const [failed, setFailed] = useState(false);

  return (
    <HostTitle title={attachment.name}>
      <button
        type="button"
        aria-label={video ? labels.videoAttachment(attachment.name) : attachment.name}
        className="pn-space-th-thumb"
        onClick={(event) => {
          onOpen(event.currentTarget);
        }}
      >
        {!failed && (
          <img
            src={src}
            alt=""
            loading="lazy"
            decoding="async"
            width={64}
            height={64}
            onError={() => {
              setFailed(true);
            }}
          />
        )}
        {video && <PlayMark />}
      </button>
    </HostTitle>
  );
};

const Attachments = ({
  attachments,
  labels,
  onOpen,
}: {
  attachments: readonly SpaceAttachment[] | undefined;
  labels: SpaceLabels;
  onOpen: (key: string, from: HTMLElement) => void;
}) =>
  attachments === undefined || attachments.length === 0 ? null : (
    <div className="pn-space-th-attachments">
      {attachments.map((attachment) => {
        const open = (from: HTMLElement) => {
          onOpen(attachment.key, from);
        };

        if (attachment.picture !== undefined)
          return attachment.picture.src === undefined ? (
            <span
              key={attachment.key}
              role="img"
              aria-label={attachment.picture.video ? labels.videoAttachment(attachment.name) : attachment.name}
              className="pn-space-th-thumb-wait"
            />
          ) : (
            <Thumb
              key={attachment.key}
              attachment={attachment}
              src={attachment.picture.src}
              video={attachment.picture.video}
              labels={labels}
              onOpen={open}
            />
          );

        return (
          <button
            key={attachment.key}
            type="button"
            className="pn-space-th-chip"
            onClick={(event) => {
              open(event.currentTarget);
            }}
          >
            <SpaceFileIcon path={attachment.path} kind={attachment.kind} size={12} />
            <span>{attachment.name}</span>
          </button>
        );
      })}
    </div>
  );

const RefCard = ({
  part,
  onOpenLink,
}: {
  part: Extract<SpaceThreadPart, { kind: "ref" }>;
  onOpenLink: Opens["onOpenLink"];
}) => {
  const href = safeUrl(part.link.url);

  const inside = (
    <>
      <span className="pn-space-file-box">
        <RefIcon provider={part.link.provider} />
      </span>
      <span className="pn-space-file-text">
        <span className="pn-space-th-ref-line">
          <span className="pn-space-th-ref-key">{part.link.key}</span>
          {part.link.title !== undefined && part.link.title !== "" && (
            <>
              {" "}
              {part.link.title}
            </>
          )}
        </span>
        <span className="pn-space-file-sub">{part.subtitle}</span>
      </span>
    </>
  );

  if (href === undefined) return <span className="pn-space-th-ref">{inside}</span>;

  return (
    <HostTitle title={href}>
      <a
        href={href}
        target="_blank"
        rel="noreferrer"
        className="pn-space-th-ref"
        onClick={
          onOpenLink === undefined
            ? undefined
            : (event) => {
                event.preventDefault();

                onOpenLink(href, event);
              }
        }
      >
        {inside}
      </a>
    </HostTitle>
  );
};

const choiceOf = (choice: string | SpaceThreadChoice): SpaceThreadChoice =>
  typeof choice === "string" ? { label: choice } : choice;

const Question = ({
  part,
  labels,
  opens,
}: {
  part: Extract<SpaceThreadPart, { kind: "question" }>;
  labels: SpaceLabels;
  opens: Opens;
}) => {
  const { question } = part;
  const prompt = question.promptBody ?? question.prompt;
  const box = useRef<HTMLDivElement>(null);
  const was = useRef(question.state);

  useLayoutEffect(() => {
    const before = was.current;

    was.current = question.state;

    if (before !== "open" || question.state === "open") return;

    const lost = document.activeElement === null || document.activeElement === document.body;

    if (lost) box.current?.focus({ preventScroll: true });
  }, [question.state]);

  const attachments = <Attachments attachments={part.attachments} labels={labels} onOpen={opens.onOpenAttachment} />;

  if (question.state === "open" && question.card === undefined)
    return (
      <div className="pn-space-th-question" data-loading="" aria-busy="true">
        <span className="pn-space-th-eyebrow">{labels.questionForYou}</span>
        <div className="pn-space-th-loading-prompt">{prompt}</div>
      </div>
    );

  if (question.state === "open")
    return (
      <div className="pn-space-th-open">
        {question.card}
        {attachments}
        {question.error !== undefined && (
          <span role="alert" className="pn-space-th-error">
            {question.error}
          </span>
        )}
      </div>
    );

  const choices = question.choices.map(choiceOf);

  return (
    <>
      <div ref={box} tabIndex={-1} className="pn-space-th-question">
        <span className="pn-space-th-eyebrow">{labels.question}</span>
        <div className="pn-space-th-prompt">{prompt}</div>
        {question.state === "answered" ? (
          <p className="pn-space-th-answered">
            <span className="pn-space-th-answered-mark">
              <CheckMark />
            </span>
            <span>{question.answer}</span>
          </p>
        ) : (
          <>
            {choices.length > 0 && (
              <ul className="pn-space-th-choices">
                {choices.map((choice, index) => (
                  <li key={`${String(index)}-${choice.label}`}>
                    <SpaceText text={choice.label} />
                    {choice.recommended === true && (
                      <span className="pn-space-th-pick"> {labels.recommended}</span>
                    )}
                  </li>
                ))}
              </ul>
            )}
            {question.note !== undefined && (
              <p className="pn-space-th-note pn-space-small">
                <SpaceText text={question.note} />
              </p>
            )}
          </>
        )}
      </div>
      {attachments}
    </>
  );
};

const Part = ({ part, labels, opens }: { part: SpaceThreadPart; labels: SpaceLabels; opens: Opens }) => {
  const { onOpenFile, onOpenAttachment } = opens;

  switch (part.kind) {
    case "text":
      return (
        <p className="pn-space-th-text">
          <Inline text={part.text} rich={part.rich === true} />
        </p>
      );
    case "done":
      return (
        <Done>
          <Inline text={part.text} />
        </Done>
      );
    case "message":
      return (
        <div className="pn-space-th-message">
          {part.body ?? (
            <span className="pn-space-th-plain">
              <SpaceText text={part.text} />
            </span>
          )}
          <Attachments attachments={part.attachments} labels={labels} onOpen={onOpenAttachment} />
        </div>
      );
    case "files":
      return (
        <div className="pn-space-th-files">
          <span className="pn-space-th-files-heading">{part.heading}</span>
          <div className="pn-space-th-files-grid">
            {part.files.map((file) => (
              <SpaceFileCard
                key={file.path}
                file={file}
                onOpen={() => {
                  onOpenFile(file.path);
                }}
              />
            ))}
          </div>
        </div>
      );
    case "approved":
      return (
        <div className="pn-space-th-approved">
          <Done>{part.text}</Done>
          {part.file !== undefined && (
            <SpaceFileCard
              file={part.file}
              fixed
              onOpen={() => {
                if (part.file !== undefined) onOpenFile(part.file.path);
              }}
            />
          )}
        </div>
      );
    case "ref":
      return <RefCard part={part} onOpenLink={opens.onOpenLink} />;
    case "question":
      return <Question part={part} labels={labels} opens={opens} />;
  }
};

const densityOf = (group: SpaceThreadGroup) =>
  group.parts.some((part) => part.kind === "question")
    ? "asking"
    : group.parts.some((part) => ["files", "approved", "ref"].includes(part.kind))
      ? "rich"
      : "plain";

const Item = memo(function Item({
  group,
  labels,
  opens,
  level,
}: {
  group: SpaceThreadGroup;
  labels: SpaceLabels;
  opens: Opens;
  level: number;
}) {
  const Name = `h${String(Math.min(level, 6))}` as "h3";
  const nameId = useId();

  return (
    <article
      aria-labelledby={nameId}
      data-seqs={group.seqs}
      className="pn-space-th-item"
      data-eager={group.eager === true ? "" : undefined}
      data-pending={group.pending === true ? "" : undefined}
    >
      {group.avatar}
      <div className="pn-space-th-body" data-density={group.density ?? densityOf(group)}>
        <div className="pn-space-th-head">
          <Name id={nameId} className="pn-space-th-name">
            {group.name}
          </Name>
          <span className="pn-space-th-meta">
            <time dateTime={group.at}>{group.time}</time>
            {group.extra !== undefined && ` ${labels.separator}${group.extra}`}
          </span>
        </div>
        {group.parts.map((part) => (
          <Part key={part.key} part={part} labels={labels} opens={opens} />
        ))}
      </div>
    </article>
  );
});

const Earlier = ({
  onLoad,
  labels,
  scroller,
}: {
  onLoad: () => Promise<void>;
  labels: SpaceLabels;
  scroller: { readonly current: HTMLDivElement | null };
}) => {
  const [state, setState] = useState<"waiting" | "loading" | "failed">("waiting");
  const line = useRef<HTMLDivElement>(null);

  const load = useCallback(() => {
    setState("loading");

    onLoad().then(
      () => {
        setState("waiting");
      },
      () => {
        setState("failed");
      },
    );
  }, [onLoad]);

  useEffect(() => {
    const node = line.current;

    if (node === null || state !== "waiting" || typeof IntersectionObserver !== "function") return undefined;

    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return;

        observer.disconnect();

        load();
      },
      { root: scroller.current, rootMargin: "400px 0px 0px 0px" },
    );

    observer.observe(node);

    return () => {
      observer.disconnect();
    };
  }, [load, scroller, state]);

  return (
    <div ref={line} role="status" className="pn-space-th-earlier" data-failed={state === "failed" ? "" : undefined}>
      {state === "loading" && labels.loadingEarlier}
      {state === "failed" && (
        <>
          {labels.earlierFailed}{" "}
          <button type="button" className="pn-space-th-retry" onClick={load}>
            {labels.tryAgain}
          </button>
        </>
      )}
    </div>
  );
};

const History = ({
  filter,
  groups,
  earlier,
  onSeen,
  labels,
  opens,
  level,
}: {
  filter: Exclude<SpaceThreadFilter, "decisions">;
  groups: readonly SpaceThreadGroup[];
  earlier: { readonly key: string | number; readonly onLoad: () => Promise<void> } | undefined;
  onSeen: (() => void) | undefined;
  labels: SpaceLabels;
  opens: Opens;
  level: number;
}) => {
  const scroller = useRef<HTMLDivElement>(null);
  const line = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const node = scroller.current;
    const mark = line.current;

    if (node === null || mark === null) return;

    const above = mark.getBoundingClientRect().top - node.getBoundingClientRect().top - 20;

    if (above < 0) node.scrollTop += above;
  }, []);

  const check = useCallback(() => {
    const node = scroller.current;

    if (filter === "all" && onSeen !== undefined && node !== null && !document.hidden && -node.scrollTop <= bottomSlackPx)
      onSeen();
  }, [filter, onSeen]);

  useEffect(() => {
    const node = scroller.current;

    node?.addEventListener("scroll", check, { passive: true });

    document.addEventListener("visibilitychange", check);

    return () => {
      node?.removeEventListener("scroll", check);

      document.removeEventListener("visibilitychange", check);
    };
  }, [check]);

  useEffect(check, [check, groups]);

  return (
    <div ref={scroller} className="pn-space-th-scroller">
      <div role="log" aria-label={labels.thread} className="pn-space-th-list">
        {earlier !== undefined && <Earlier key={earlier.key} onLoad={earlier.onLoad} labels={labels} scroller={scroller} />}
        {groups.length === 0 && (
          <p className="pn-space-th-empty">{filter === "questions" ? labels.noQuestions : labels.nothingYet}</p>
        )}
        {groups.map((group) => (
          <div key={group.key} className="pn-space-th-row">
            {group.day !== undefined && <div className="pn-space-th-day">{group.day}</div>}
            {group.firstNew === true && (
              <div ref={line} className="pn-space-th-new">
                <div />
                <span>{labels.newMarker}</span>
              </div>
            )}
            <Item group={group} labels={labels} opens={opens} level={level} />
          </div>
        ))}
      </div>
    </div>
  );
};

const Decisions = ({ decisions, labels }: { decisions: readonly SpaceThreadDecision[]; labels: SpaceLabels }) => (
  <div className="pn-space-th-decisions">
    <div className="pn-space-th-decision-list">
      {decisions.length === 0 && <p className="pn-space-th-empty">{labels.noDecisions}</p>}
      {decisions.length > 0 && (
        <ul className="pn-space-th-decision-items" aria-label={labels.decisions}>
          {decisions.map((decision) => (
            <li key={decision.id} data-decision={decision.id} className="pn-space-th-decision">
              <span className="pn-space-th-decision-title">{decision.title}</span>
              <span className="pn-space-th-decision-chosen">
                <SpaceText text={decision.chosen} />
              </span>
              {decision.why !== undefined && (
                <span className="pn-space-th-decision-why pn-space-small">
                  <SpaceText text={decision.why} />
                </span>
              )}
              {decision.turnedDown !== undefined && (
                <span className="pn-space-th-decision-down">{labels.turnedDown(decision.turnedDown)}</span>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  </div>
);

const fieldSizing =
  typeof CSS !== "undefined" && typeof CSS.supports === "function" && CSS.supports("field-sizing", "content");

const Composer = ({ composer, labels }: { composer: SpaceComposer; labels: SpaceLabels }) => {
  const { draft: store } = composer;
  const draft = useSyncExternalStore(store.subscribe, store.get, store.get) ?? "";
  const sending = useRef(false);
  const field = useRef<HTMLTextAreaElement>(null);
  const [error, setError] = useState<string>();

  useLayoutEffect(() => {
    const node = field.current;

    if (fieldSizing || node === null) return;

    node.style.height = "auto";

    node.style.height = `${String(Math.min(node.scrollHeight, 200))}px`;
  }, [draft]);

  const post = async () => {
    const text = draft.trim();

    if (text === "" || sending.current) return;

    sending.current = true;

    if (document.activeElement !== field.current) field.current?.focus({ preventScroll: true });

    store.set(undefined);

    setError(undefined);

    const failed = await composer.onSend(text).catch(() => labels.notSent);

    sending.current = false;

    if (failed === undefined) return;

    const typed = store.get() ?? "";

    store.set(typed.trim() === "" ? text : `${text}\n\n${typed}`);

    setError(failed);
  };

  return (
    <div className="pn-space-th-composer">
      <form
        className="pn-space-th-form"
        onSubmit={(event) => {
          event.preventDefault();

          void post();
        }}
      >
        <textarea
          ref={field}
          value={draft}
          rows={1}
          maxLength={composer.maxLength ?? 20_000}
          placeholder={labels.writeToEveryone}
          aria-label={labels.writeToEveryone}
          aria-invalid={error !== undefined}
          onChange={(event) => {
            store.set(event.target.value === "" ? undefined : event.target.value);
          }}
          onKeyDown={(event) => {
            if (
              event.key !== "Enter" ||
              event.shiftKey ||
              event.nativeEvent.isComposing ||
              event.keyCode === 229 ||
              touch()
            )
              return;

            event.preventDefault();

            void post();
          }}
          className="pn-space-th-field"
        />
        <button
          type="submit"
          disabled={draft.trim() === ""}
          className="pn-space-th-send"
          data-empty={draft.trim() === "" ? "" : undefined}
        >
          {labels.send}
        </button>
      </form>
      {error !== undefined && (
        <span role="alert" className="pn-space-th-error">
          {error}
        </span>
      )}
    </div>
  );
};

const filterOrder: readonly SpaceThreadFilter[] = ["all", "questions", "decisions"];

const Filters = ({
  filter,
  counts,
  labels,
  onFilter,
}: {
  filter: SpaceThreadFilter;
  counts: { readonly questions: number; readonly decisions: number };
  labels: SpaceLabels;
  onFilter: (filter: SpaceThreadFilter) => void;
}) => {
  const buttons = useRef(new Map<SpaceThreadFilter, HTMLButtonElement>());

  const move = (event: KeyboardEvent<HTMLDivElement>) => {
    const at = filterOrder.indexOf(filter);
    const last = filterOrder.length - 1;

    const to =
      event.key === "ArrowRight" || event.key === "ArrowDown"
        ? at === last
          ? 0
          : at + 1
        : event.key === "ArrowLeft" || event.key === "ArrowUp"
          ? at === 0
            ? last
            : at - 1
          : event.key === "Home"
            ? 0
            : event.key === "End"
              ? last
              : undefined;

    const next = to === undefined ? undefined : filterOrder[to];

    if (next === undefined) return;

    event.preventDefault();

    onFilter(next);

    buttons.current.get(next)?.focus();
  };

  const item = (value: SpaceThreadFilter, label: string, badge?: ReactNode) => (
    <button
      key={value}
      ref={(node) => {
        if (node === null) buttons.current.delete(value);
        else buttons.current.set(value, node);
      }}
      type="button"
      role="radio"
      aria-checked={filter === value}
      tabIndex={filter === value ? 0 : -1}
      className="pn-space-th-segment"
      onClick={() => {
        onFilter(value);
      }}
    >
      {label}
      {badge !== undefined && <span className="pn-space-sr"> </span>}
      {badge}
    </button>
  );

  return (
    <div className="pn-space-th-filters">
      <div className="pn-space-th-filters-in">
        <div role="radiogroup" aria-label={labels.threadFilter} className="pn-space-th-segments" onKeyDown={move}>
          {item("all", labels.all)}
          {item(
            "questions",
            labels.questionsFilter,
            counts.questions > 0 ? (
              <span className="pn-space-th-badge" data-tone="risk">
                {counts.questions}
              </span>
            ) : undefined,
          )}
          {item("decisions", labels.decisions, <span className="pn-space-th-badge">{counts.decisions}</span>)}
        </div>
      </div>
    </div>
  );
};

/**
 * A space's thread: the All / Questions / Decisions filter, the history (or
 * the key decisions) and the composer. Draws what the host gives it; the host
 * groups the items, renders markdown and answering cards, keeps the draft and
 * sends. Put it in a parent of bounded height that lays it out as a flex item:
 * the history scrolls inside it.
 */
export const SpaceThread = ({
  filter,
  onFilter,
  counts,
  groups,
  decisions,
  earlier,
  onSeen,
  composer,
  onOpenFile,
  onOpenAttachment,
  onOpenLink,
  labels: given,
  headingLevel = 3,
}: {
  filter: SpaceThreadFilter;
  onFilter: (filter: SpaceThreadFilter) => void;
  counts: { readonly questions: number; readonly decisions: number };
  /** The items for the filter shown (all or questions), oldest first. */
  groups: readonly SpaceThreadGroup[];
  decisions: readonly SpaceThreadDecision[];
  /** Older items to load as the reader nears the top; `key` changes when more arrive. A rejected load offers a retry. */
  earlier?: { readonly key: string | number; readonly onLoad: () => Promise<void> } | undefined;
  /**
   * The reader is at the newest item of All with the page in view: on scroll, on the page coming back into view, and
   * whenever `groups` changes. Called again each time, so mark seen up to the newest item the host has.
   */
  onSeen?: (() => void) | undefined;
  /** None: the thread is closed to this viewer. */
  composer?: SpaceComposer | undefined;
  onOpenFile: (path: string) => void;
  onOpenAttachment: (key: string, from: HTMLElement) => void;
  /** A link card was pressed; without it the link opens in a new tab. Only http(s) links are links. */
  onOpenLink?: ((url: string, event: MouseEvent<HTMLAnchorElement>) => void) | undefined;
  /** Stable (or undefined) so items do not redraw on every render. */
  labels?: SpaceLabelsInput | undefined;
  /** The level of each author's name. Default 3. */
  headingLevel?: 2 | 3 | 4 | 5 | 6 | undefined;
}) => {
  const labels = useMemo(() => spaceLabels(given), [given]);
  const latest = useRef({ onOpenFile, onOpenAttachment, onOpenLink });

  latest.current = { onOpenFile, onOpenAttachment, onOpenLink };

  const linkSeam = onOpenLink !== undefined;

  const opens = useMemo<Opens>(
    () => ({
      onOpenFile: (path) => {
        latest.current.onOpenFile(path);
      },
      onOpenAttachment: (key, from) => {
        latest.current.onOpenAttachment(key, from);
      },
      onOpenLink: linkSeam
        ? (url, event) => {
            latest.current.onOpenLink?.(url, event);
          }
        : undefined,
    }),
    [linkSeam],
  );

  return (
    <div className="pn-space-thread">
      <Filters filter={filter} counts={counts} labels={labels} onFilter={onFilter} />
      {filter === "decisions" ? (
        <Decisions decisions={decisions} labels={labels} />
      ) : (
        <History
          key={filter}
          filter={filter}
          groups={groups}
          earlier={earlier}
          onSeen={onSeen}
          labels={labels}
          opens={opens}
          level={headingLevel}
        />
      )}
      {composer !== undefined && <Composer composer={composer} labels={labels} />}
    </div>
  );
};
