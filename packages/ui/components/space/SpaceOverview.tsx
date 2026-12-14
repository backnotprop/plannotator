import { type MouseEvent, type ReactNode, useLayoutEffect, useRef, useState } from "react";
import { HostTitle } from "../HostTitle";
import { useSpaceLiveEffects } from "./live";
import { type SpaceLabels, type SpaceLabelsInput, spaceLabels } from "./labels";
import { SpaceFileIcon } from "./fileMarks";
import { useSpacePopups } from "./lazyPopups";
import type { SpaceFileKind } from "./marks";
import { Pierre, type PierreIcon } from "./pierre";
import {
  BrandGithub16,
  BrandLinear16,
  CircleCheck16,
  Comment16,
  CommentSolid10,
  EllipsisSolid16,
  Link16,
  Plus16,
} from "./pierreIcons";

export interface SpaceFile {
  readonly path: string;
  /** "Full plan · 3 comments". */
  readonly subtitle: string;
  readonly kind: SpaceFileKind;
  /** An agent reading or writing this file now (see @plannotator/contract/activity). */
  readonly live?: SpaceFileLive | undefined;
}

export interface SpaceFileLive {
  /** "Claude Code · writing": shown in place of the subtitle. */
  readonly text: string;
  /** The agent's mark, after the text. */
  readonly mark?: ReactNode | undefined;
  readonly doing: "reading" | "writing";
  /** Writes so far (`editSeq`): each new one replays the rebuild. */
  readonly writes: number;
}

export type SpaceArtifactFace =
  | { readonly type: "image"; readonly src?: string | undefined }
  | { readonly type: "video"; readonly poster?: string | undefined }
  | { readonly type: "file"; readonly kind: SpaceFileKind; readonly label?: string | undefined };

export interface SpaceArtifact {
  readonly id: string;
  readonly path: string;
  readonly name: string;
  readonly face: SpaceArtifactFace;
  /** Open comments on it. */
  readonly comments: number;
}

export type SpaceLinkProvider = "github" | "gitlab" | "bitbucket" | "linear" | "jira" | "asana" | "other";

export interface SpaceLink {
  readonly url: string;
  /** "acme/harbor#412", "ENG-412". */
  readonly key: string;
  readonly title?: string | undefined;
  readonly provider: SpaceLinkProvider | (string & {});
  /** "Open as of 11:02 AM · step 4 · 2 reviews". */
  readonly meta: string;
}

/** What adding a link did: an error to show at once, or the send, which may still fail. */
export type SpaceLinkAdd = { readonly error: string } | { readonly sent: Promise<string | undefined> };

export interface SpaceOverviewView {
  readonly thread: {
    readonly questions: number;
    /** "for you" after the count: the viewer may answer. */
    readonly forYou: boolean;
    /** "10 new". */
    readonly fresh?: string | undefined;
  };
  /** The newest message, shown under Thread while the space is being shaped. */
  readonly latest?:
    | { readonly avatar: ReactNode; readonly name: string; readonly time: string; readonly text: string }
    | undefined;
  readonly decisions: { readonly count: number; readonly today: number };
  readonly files: readonly SpaceFile[];
  readonly artifacts: readonly SpaceArtifact[];
  readonly links: readonly SpaceLink[];
}

export interface SpaceLinkActions {
  readonly signedIn: boolean;
  readonly canAdd: boolean;
  readonly canRemove: boolean;
  readonly onAdd: (text: string) => Promise<SpaceLinkAdd>;
  /** Resolves to an error to show under the links, if removing failed. */
  readonly onRemove: (url: string) => Promise<string | undefined>;
  /** The add field took focus: load what adding needs. */
  readonly onFocusAdd?: (() => void) | undefined;
  /** Opens a link the host's way; without it a link opens in a new tab. */
  readonly onOpen?: ((url: string) => void) | undefined;
  /** Copies a link the host's way; without it the page's clipboard. */
  readonly onCopy?: ((url: string) => void) | undefined;
}

const readOnly: SpaceLinkActions = {
  signedIn: false,
  canAdd: false,
  canRemove: false,
  onAdd: async () => ({ error: "" }),
  onRemove: async () => undefined,
};

const count = new Intl.NumberFormat();
const firstRows = 48;
const capAbove = 60;

const Heading = ({ title, total, level }: { title: string; total?: number | undefined; level: number }) => {
  const Tag = `h${String(Math.min(level, 6))}` as "h2";

  return (
    <div className="pn-space-ov-heading">
      <Tag>{title}</Tag>
      {total !== undefined && <span>{count.format(total)}</span>}
    </div>
  );
};

const EntryRow = ({
  icon,
  title,
  children,
  onOpen,
}: {
  icon: ReactNode;
  title: string;
  children: ReactNode;
  onOpen: () => void;
}) => (
  <button type="button" onClick={onOpen} className="pn-space-ov-row">
    {icon}
    <span className="pn-space-ov-row-title">{title}</span>
    <span className="pn-space-ov-row-meta">{children}</span>
  </button>
);

const Mark = ({ icon }: { icon: PierreIcon }) => (
  <span className="pn-space-mark" data-tone="icon">
    <Pierre icon={icon} />
  </span>
);

/** A file as a card; the default for `renderFile`. While an agent works in it, the card goes live. */
export const SpaceFileCard = ({
  file,
  onOpen,
  fixed = false,
}: {
  file: SpaceFile;
  onOpen: () => void;
  /** A fixed width (264px) rather than its column's. */
  fixed?: boolean | undefined;
}) => {
  const self = useRef<HTMLButtonElement>(null);
  const { live } = file;
  const loaded = useSpaceLiveEffects(live !== undefined);
  const fx = live === undefined ? undefined : loaded;
  const writes = live?.doing === "writing" ? live.writes : undefined;
  const seen = useRef(writes ?? 0);
  const [replay, setReplay] = useState<number>();

  useLayoutEffect(() => {
    if (live === undefined) {
      seen.current = 0;

      setReplay(undefined);

      return;
    }

    if (writes !== undefined && writes > seen.current) {
      seen.current = writes;

      setReplay(writes);
    }
  }, [live, writes]);

  return (
    <HostTitle title={file.path}>
      <button ref={self} type="button" className="pn-space-file-card" data-fixed={fixed ? "" : undefined} onClick={onOpen}>
        <span data-part="" data-box="" className="pn-space-file-box">
          <span className={fx === undefined ? "pn-space-file-glyph" : "pn-space-file-glyph pn-space-file-glyph-off"}>
            <SpaceFileIcon path={file.path} kind={file.kind} size={16} />
          </span>
          {fx !== undefined && <fx.IconMatrix />}
        </span>
        <span data-part="" className="pn-space-file-text">
          <span data-line="" className="pn-space-file-name">
            {file.path.split("/").at(-1) ?? file.path}
          </span>
          {live === undefined ? (
            <span className="pn-space-file-sub">{file.subtitle}</span>
          ) : fx === undefined ? (
            <span className="pn-space-live-writing">{live.text}</span>
          ) : (
            <fx.Writing text={live.text} />
          )}
        </span>
        {fx !== undefined && live !== undefined && (
          <>
            {live.mark !== undefined && (
              <span data-part="" className="pn-space-file-mark">
                {live.mark}
              </span>
            )}
            {live.doing === "writing" && replay !== undefined && <fx.Rebuild key={replay} card={self} />}
          </>
        )}
      </button>
    </HostTitle>
  );
};

const Picture = ({ src, onFail }: { src: string; onFail: () => void }) => {
  const [ready, setReady] = useState(false);

  return (
    <img
      src={src}
      alt=""
      loading="lazy"
      decoding="async"
      draggable={false}
      className="pn-space-art-img"
      data-ready={ready ? "" : undefined}
      onLoad={() => {
        setReady(true);
      }}
      onError={onFail}
    />
  );
};

const DocFace = ({ path, kind, label, labels }: { path: string; kind: SpaceFileKind; label: string | undefined; labels: SpaceLabels }) => (
  <span className="pn-space-art-doc">
    <span className="pn-space-art-doc-box">
      <SpaceFileIcon path={path} kind={kind} size={16} />
    </span>
    <span className="pn-space-art-doc-word">
      {/\.pdf$/iu.test(path) ? labels.fileKinds.pdf : (label ?? labels.fileKinds[kind])}
    </span>
  </span>
);

const Face = ({ artifact, labels }: { artifact: SpaceArtifact; labels: SpaceLabels }) => {
  const [failed, setFailed] = useState(false);
  const { face } = artifact;
  const fail = () => {
    setFailed(true);
  };

  if (face.type === "file") return <DocFace path={artifact.path} kind={face.kind} label={face.label} labels={labels} />;

  if (failed) return <DocFace path={artifact.path} kind={face.type} label={undefined} labels={labels} />;

  if (face.type === "video")
    return (
      <>
        {face.poster !== undefined && <Picture src={face.poster} onFail={fail} />}
        <span className="pn-space-art-play">
          <span>
            <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
              <path d="M2.5 1.5v7l6-3.5z" fill="#fff" />
            </svg>
          </span>
        </span>
      </>
    );

  return face.src === undefined ? null : <Picture src={face.src} onFail={fail} />;
};

const Artifacts = ({
  items,
  labels,
  onOpen,
  onWarm,
}: {
  items: readonly SpaceArtifact[];
  labels: SpaceLabels;
  onOpen: (id: string, from: HTMLElement) => void;
  onWarm: (() => void) | undefined;
}) => {
  const [all, setAll] = useState(false);
  const grid = useRef<HTMLUListElement>(null);
  const shown = all || items.length <= capAbove ? items : items.slice(0, firstRows);

  return (
    <div className="pn-space-arts">
      <ul ref={grid} className="pn-space-arts-grid">
        {shown.map((item) => (
          <li key={item.id} className="pn-space-art">
            <HostTitle title={item.path}>
              <button
                type="button"
                className="pn-space-art-open"
                onPointerDown={onWarm}
                onClick={(event) => {
                  onOpen(item.id, event.currentTarget);
                }}
              >
                <span className="pn-space-art-face">
                  <Face artifact={item} labels={labels} />
                  {item.comments > 0 && (
                    <span className="pn-space-art-badge">
                      <span className="pn-space-mark" data-tone="icon">
                        <Pierre icon={CommentSolid10} />
                      </span>
                      <span aria-hidden>{item.comments}</span>
                      <span className="pn-space-sr">{labels.openComments(item.comments)}</span>
                    </span>
                  )}
                </span>
                <span className="pn-space-art-name">{item.name}</span>
              </button>
            </HostTitle>
          </li>
        ))}
      </ul>
      {shown.length < items.length && (
        <button
          type="button"
          className="pn-space-show-all"
          onClick={() => {
            setAll(true);
            requestAnimationFrame(() => {
              grid.current?.children[firstRows]?.querySelector("button")?.focus();
            });
          }}
        >
          {labels.showAll(items.length)}
        </button>
      )}
    </div>
  );
};

// The marks of ../GitLabIcon and ../PRPlatformIcon (Bitbucket), drawn as they are.
const GitLabMark = () => (
  <svg className="pn-space-ref-platform-mark" viewBox="90 90 200 195" fill="currentColor" aria-hidden>
    <path d="M282.83 170.73l-.27-.69-26.14-68.22a6.81 6.81 0 00-2.69-3.24 7 7 0 00-8 .43 7 7 0 00-2.32 3.52l-17.65 54h-71.47l-17.65-54a6.86 6.86 0 00-2.32-3.53 7 7 0 00-8-.43 6.87 6.87 0 00-2.69 3.24L97.44 170l-.26.69a48.54 48.54 0 0016.1 56.1l.09.07.24.17 39.82 29.82 19.7 14.91 12 9.06a8.07 8.07 0 009.76 0l12-9.06 19.7-14.91 40.06-30 .1-.08a48.56 48.56 0 0016.08-56.04z" />
    <path d="M282.83 170.73l-.27-.69a88.3 88.3 0 00-35.15 15.8L190 229.25c19.55 14.79 36.57 27.64 36.57 27.64l40.06-30 .1-.08a48.56 48.56 0 0016.1-56.08z" opacity="0.7" />
    <path d="M153.43 256.89l19.7 14.91 12 9.06a8.07 8.07 0 009.76 0l12-9.06 19.7-14.91s-17.04-12.89-36.59-27.64c-19.55 14.75-36.57 27.64-36.57 27.64z" opacity="0.85" />
    <path d="M132.58 185.84A88.19 88.19 0 0097.44 170l-.26.69a48.54 48.54 0 0016.1 56.1l.09.07.24.17 39.82 29.82s17-12.85 36.57-27.64z" opacity="0.7" />
  </svg>
);

const BitbucketMark = () => (
  <svg className="pn-space-ref-platform-mark" viewBox="0 0 24 24" fill="currentColor" aria-hidden>
    <path d="M.778 1.213a.768.768 0 00-.768.892l3.263 19.81c.084.5.515.868 1.022.873H19.95a.772.772 0 00.77-.646l3.27-20.03a.768.768 0 00-.768-.891zM14.52 15.53H9.522L8.17 8.466h7.561z" />
  </svg>
);

export const RefIcon = ({ provider }: { provider: string }) => {
  if (provider === "github") return <Pierre icon={BrandGithub16} className="pn-space-ref-icon" />;

  if (provider === "linear") return <Pierre icon={BrandLinear16} className="pn-space-ref-icon" />;

  if (provider === "gitlab" || provider === "bitbucket")
    return (
      <span className="pn-space-ref-platform">{provider === "gitlab" ? <GitLabMark /> : <BitbucketMark />}</span>
    );

  return <Pierre icon={Link16} className="pn-space-ref-icon" />;
};

const copy = (url: string) => {
  try {
    void navigator.clipboard.writeText(url).catch(() => undefined);
  } catch {
    // No clipboard here (an insecure page): nothing to copy to.
  }
};

const RowMenu = ({
  link,
  labels,
  container,
  onCopy,
  onRemove,
}: {
  link: SpaceLink;
  labels: SpaceLabels;
  container: HTMLElement | null | undefined;
  onCopy: (() => void) | undefined;
  onRemove: (() => void) | undefined;
}) => {
  const { popups, ask } = useSpacePopups();
  const pressed = useRef(false);
  const icon = (
    <span className="pn-space-mark" data-tone="icon">
      <Pierre icon={EllipsisSolid16} />
    </span>
  );

  return (
    <span className="pn-space-link-more">
      {popups === undefined ? (
        <button
          type="button"
          aria-label={labels.linkMenu(link.key)}
          aria-haspopup="menu"
          aria-expanded={false}
          className="pn-space-link-more-button"
          onPointerEnter={ask}
          onFocus={ask}
          onClick={() => {
            pressed.current = true;
            ask();
          }}
        >
          {icon}
        </button>
      ) : (
        <popups.LinkMenu
          label={labels.linkMenu(link.key)}
          icon={icon}
          container={container}
          copyLabel={labels.copyLink}
          removeLabel={labels.removeLink}
          open={pressed.current}
          onCopy={() => {
            if (onCopy === undefined) copy(link.url);
            else onCopy();
          }}
          onRemove={onRemove}
        />
      )}
    </span>
  );
};

const Links = ({
  links,
  actions,
  labels,
  container,
}: {
  links: readonly SpaceLink[];
  actions: SpaceLinkActions;
  labels: SpaceLabels;
  container: HTMLElement | null | undefined;
}) => {
  const [text, setText] = useState("");
  const [error, setError] = useState<string>();
  const typed = useRef("");
  const busy = useRef(false);

  const type = (value: string) => {
    typed.current = value;
    setText(value);
  };

  const add = async () => {
    const pasted = text.trim();

    if (pasted === "" || busy.current) return;

    busy.current = true;

    try {
      const result = await actions.onAdd(pasted);

      if ("error" in result) {
        setError(result.error);

        return;
      }

      type("");
      setError(undefined);

      const failed = await result.sent;

      if (failed !== undefined) {
        if (typed.current === "") type(pasted);

        setError(failed);
      }
    } catch {
      setError(labels.linkFailed);
    } finally {
      busy.current = false;
    }
  };

  const remove = (url: string) => {
    setError(undefined);

    actions.onRemove(url).then(
      (failed) => {
        if (failed !== undefined) setError(failed);
      },
      () => {
        setError(labels.linkFailed);
      },
    );
  };

  const open =
    actions.onOpen === undefined
      ? undefined
      : (event: MouseEvent<HTMLAnchorElement>, url: string) => {
          if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;

          event.preventDefault();
          actions.onOpen?.(url);
        };

  const alert =
    error === undefined ? null : (
      <HostTitle title={error}>
        <span role="alert" className="pn-space-link-error">
          {error}
        </span>
      </HostTitle>
    );

  return (
    <>
      <div className="pn-space-links">
        {links.length > 0 && (
          <ul className="pn-space-link-list">
            {links.map((link) => (
              <li key={link.url} className="pn-space-link-row">
                <HostTitle title={link.url}>
                  <a
                    href={link.url}
                    target="_blank"
                    rel="noreferrer"
                    className="pn-space-link-open"
                    data-menu={actions.signedIn ? "" : undefined}
                    onClick={
                      open === undefined
                        ? undefined
                        : (event) => {
                            open(event, link.url);
                          }
                    }
                  >
                    <RefIcon provider={link.provider} />
                    <span className="pn-space-link-text">
                      <span className="pn-space-link-key">{link.key}</span>
                      {link.title !== undefined && link.title !== "" && (
                        <span className="pn-space-link-title"> {link.title}</span>
                      )}
                    </span>
                    <span className="pn-space-link-meta">{link.meta}</span>
                  </a>
                </HostTitle>
                {actions.signedIn && (
                  <RowMenu
                    link={link}
                    labels={labels}
                    container={container}
                    onCopy={
                      actions.onCopy === undefined
                        ? undefined
                        : () => {
                            actions.onCopy?.(link.url);
                          }
                    }
                    onRemove={
                      actions.canRemove
                        ? () => {
                            remove(link.url);
                          }
                        : undefined
                    }
                  />
                )}
              </li>
            ))}
          </ul>
        )}
        {actions.canAdd && (
          <form
            noValidate
            className="pn-space-link-add"
            data-after={links.length > 0 ? "" : undefined}
            onSubmit={(event) => {
              event.preventDefault();

              void add();
            }}
          >
            <span className="pn-space-mark" data-tone="icon">
              <Pierre icon={Plus16} />
            </span>
            <input
              value={text}
              inputMode="url"
              enterKeyHint="done"
              autoComplete="off"
              spellCheck={false}
              maxLength={2000}
              placeholder={labels.addLink}
              aria-label={labels.addLinkHelp}
              aria-invalid={error !== undefined}
              onFocus={actions.onFocusAdd}
              onChange={(event) => {
                type(event.target.value);
                setError(undefined);
              }}
              className="pn-space-link-input"
            />
            {alert}
          </form>
        )}
      </div>
      {!actions.canAdd && alert !== null && <div className="pn-space-link-alert">{alert}</div>}
    </>
  );
};

/**
 * A space's Overview tab: its people, the way into the thread and its
 * decisions, the key files, every artifact and the links. Draws only what it
 * is given; opening anything goes back to the host. Fills its parent's free
 * space (a flex row or column) and scrolls itself.
 */
export const SpaceOverview = ({
  overview,
  people,
  links = readOnly,
  onOpenThread,
  onOpenFile,
  onOpenArtifact,
  onWarmArtifact,
  renderFile,
  labels: given,
  headingLevel = 2,
  portalContainer,
}: {
  overview: SpaceOverviewView;
  /** Above the rows: Spaces draws its people row. */
  people?: ReactNode;
  /** What the viewer may do with links; without it the links are read-only. */
  links?: SpaceLinkActions | undefined;
  onOpenThread: (filter: "all" | "decisions") => void;
  onOpenFile: (path: string) => void;
  onOpenArtifact: (id: string, from: HTMLElement) => void;
  /** An artifact is about to open: load the viewer. */
  onWarmArtifact?: (() => void) | undefined;
  /** The host's own card for a file (Spaces: one an agent is editing); undefined draws `SpaceFileCard`. */
  renderFile?: ((file: SpaceFile, open: () => void) => ReactNode | undefined) | undefined;
  labels?: SpaceLabelsInput | undefined;
  /** The level of the Key files, Artifacts and Links headings. Default 2. */
  headingLevel?: 2 | 3 | 4 | undefined;
  /** Where a link's menu portals (default: body); pass the element that sets your theme. */
  portalContainer?: HTMLElement | null | undefined;
}) => {
  const labels = spaceLabels(given);
  const { thread, decisions, files, artifacts } = overview;

  return (
    <div className="pn-space-overview">
      <div className="pn-space-ov-column">
        {people}
        <div className="pn-space-ov-rows">
          <EntryRow
            icon={<Mark icon={Comment16} />}
            title={labels.thread}
            onOpen={() => {
              onOpenThread("all");
            }}
          >
            {thread.questions > 0 && (
              <span className="pn-space-ov-ask">{labels.questions(thread.questions, thread.forYou)}</span>
            )}
            {thread.fresh !== undefined && (
              <span>
                {thread.questions > 0 ? labels.separator : ""}
                {thread.fresh}
              </span>
            )}
          </EntryRow>
          {overview.latest !== undefined && (
            <div className="pn-space-ov-latest">
              {overview.latest.avatar}
              <div className="pn-space-ov-latest-body">
                <div className="pn-space-ov-latest-head">
                  <span>{overview.latest.name}</span>
                  <span>{overview.latest.time}</span>
                </div>
                <p dir="auto">{overview.latest.text}</p>
              </div>
            </div>
          )}
          <EntryRow
            icon={<Mark icon={CircleCheck16} />}
            title={labels.decisions}
            onOpen={() => {
              onOpenThread("decisions");
            }}
          >
            {labels.decisionCount(decisions.count, decisions.today)}
          </EntryRow>
        </div>
        {files.length > 0 && (
          <section className="pn-space-ov-section">
            <Heading title={labels.keyFiles} total={files.length} level={headingLevel} />
            <ul className="pn-space-ov-files">
              {files.map((file) => {
                const open = () => {
                  onOpenFile(file.path);
                };

                return (
                  <li key={file.path}>
                    {renderFile?.(file, open) ?? <SpaceFileCard file={file} onOpen={open} />}
                  </li>
                );
              })}
            </ul>
          </section>
        )}
        {artifacts.length > 0 && (
          <section className="pn-space-ov-section">
            <Heading title={labels.artifacts} total={artifacts.length} level={headingLevel} />
            <Artifacts items={artifacts} labels={labels} onOpen={onOpenArtifact} onWarm={onWarmArtifact} />
          </section>
        )}
        {(overview.links.length > 0 || links.canAdd) && (
          <section className="pn-space-ov-section">
            <Heading
              title={labels.links}
              total={overview.links.length > 0 ? overview.links.length : undefined}
              level={headingLevel}
            />
            <Links links={overview.links} actions={links} labels={labels} container={portalContainer} />
          </section>
        )}
      </div>
    </div>
  );
};
