import { Menu } from "@base-ui/react/menu";
import { Popover } from "@base-ui/react/popover";
import type { ReactNode } from "react";
import type { SpaceLabels } from "./labels";
import { agentLine, type Group } from "./people";

// Base UI's popover and menu, loaded after the space has drawn (lazyPopups.ts):
// they cost a first open about 90 KB of code and a few milliseconds to mount.

export type PeopleHandle = ReturnType<typeof Popover.createHandle<readonly Group[]>>;

export const createPeopleHandle = (): PeopleHandle => Popover.createHandle<readonly Group[]>();

export const PeopleTrigger = ({
  id,
  label,
  groups,
  handle,
  children,
}: {
  id: string;
  label: string;
  groups: readonly Group[];
  handle: PeopleHandle;
  children: ReactNode;
}) => (
  <Popover.Trigger
    id={id}
    handle={handle}
    payload={groups}
    openOnHover
    delay={200}
    closeDelay={120}
    aria-label={label}
    className="pn-space-face-button"
  >
    {children}
  </Popover.Trigger>
);

const Card = ({ group, now, labels }: { group: Group; now: number; labels: SpaceLabels }) => (
  <>
    <div className="pn-space-card-person">
      <span>{group.person.name}</span>
      {group.online && <span className="pn-space-faint">{labels.online}</span>}
    </div>
    {group.agents.length > 0 && <div className="pn-space-card-rule" />}
    {group.agents.map((agent) => (
      <div key={agent.id} className="pn-space-card-agent">
        <span className="pn-space-card-mark" data-away={agent.presence.kind === "online" ? undefined : ""}>
          {agent.mark}
        </span>
        <span className="pn-space-card-text">
          <span className="pn-space-card-name">
            {agent.name}
            {agent.computer !== undefined && agent.computer !== "" && (
              <span className="pn-space-faint"> · {agent.computer}</span>
            )}
          </span>
          <span dir="auto" className="pn-space-card-line">
            {agentLine(agent, now, labels)}
          </span>
        </span>
      </div>
    ))}
  </>
);

export const PeopleCards = ({
  handle,
  now,
  labels,
  container,
}: {
  handle: PeopleHandle;
  now: number;
  labels: SpaceLabels;
  container: HTMLElement | null | undefined;
}) => (
  <Popover.Root handle={handle}>
    {({ payload }) =>
      payload === undefined ? null : (
        <Popover.Portal container={container}>
          <Popover.Positioner side="bottom" align="start" sideOffset={6} collisionPadding={8} className="pn-space-positioner">
            <Popover.Popup aria-label={labels.people} className="pn-space-popup">
              {payload.map((group, index) => (
                <div key={group.person.id} className="pn-space-card" data-after={index > 0 ? "" : undefined}>
                  <Card group={group} now={now} labels={labels} />
                </div>
              ))}
            </Popover.Popup>
          </Popover.Positioner>
        </Popover.Portal>
      )
    }
  </Popover.Root>
);

/** A link row's menu. `open` opens it on mount (a press that came before this module loaded). */
export const LinkMenu = ({
  label,
  icon,
  container,
  copyLabel,
  removeLabel,
  open,
  onCopy,
  onRemove,
}: {
  label: string;
  icon: ReactNode;
  container: HTMLElement | null | undefined;
  copyLabel: string;
  removeLabel: string;
  open: boolean;
  onCopy: () => void;
  onRemove: (() => void) | undefined;
}) => (
  <Menu.Root modal={false} defaultOpen={open}>
    <Menu.Trigger aria-label={label} className="pn-space-link-more-button">
      {icon}
    </Menu.Trigger>
    <Menu.Portal container={container}>
      <Menu.Positioner side="bottom" align="end" sideOffset={4} className="pn-space-positioner">
        <Menu.Popup className="pn-space-link-menu">
          <Menu.Item className="pn-space-link-menu-item" onClick={onCopy}>
            {copyLabel}
          </Menu.Item>
          {onRemove !== undefined && (
            <Menu.Item className="pn-space-link-menu-item" onClick={onRemove}>
              {removeLabel}
            </Menu.Item>
          )}
        </Menu.Popup>
      </Menu.Positioner>
    </Menu.Portal>
  </Menu.Root>
);
