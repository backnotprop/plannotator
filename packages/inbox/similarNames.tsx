/** Give the first differing words room when the same opening would fill a narrow row. */
export interface ListedName {
  id: string;
  name: string;
  project?: string;
}

export interface NameParts {
  start: number;
  project?: string;
}

// A rough width in letters, not a cut point. CSS decides how much fits.
const OPENING = 14;

/** Compare each opening with its group once, including rows outside the visible window. */
export function similarNames(names: readonly ListedName[]) {
  const groups = new Map<string, { first: ListedName; common: number; projects: boolean; count: number }>();
  for (const item of names) {
    const key = item.name.slice(0, OPENING);
    const group = groups.get(key);
    if (!group) {
      groups.set(key, { first: item, common: item.name.length, projects: false, count: 1 });
      continue;
    }
    group.count++;
    if (group.first.project !== item.project) group.projects = true;
    let i = key.length;
    while (i < group.common && group.first.name[i] === item.name[i]) i++;
    group.common = i;
  }
  const parts = new Map<string, NameParts>();
  for (const { id, name, project } of names) {
    const group = groups.get(name.slice(0, OPENING))!;
    if (group.count < 2) continue;
    // Keep whole words, including a qualifier after a slash or dash. Identical names can still differ by project.
    let start = group.common < name.length ? group.common : 0;
    while (start && !/[\s/._-]/u.test(name[start - 1]!)) start--;
    if (start && name[start - 1] === ' ') start--;
    const add = group.projects && project && !name.includes(project) ? project : undefined;
    if (start || add) parts.set(id, { start, project: add });
  }
  return parts;
}

/** Keep the title intact. In a tight space the shared opening gives way first. */
export function SimilarName({ name, parts }: { name: string; parts?: NameParts }) {
  if (!parts) return name;
  return (
    <span className="ib-similar-name">
      {parts.project && <span className="ib-name-project">{parts.project} · </span>}
      {parts.start > 0 && <span className="ib-name-opening">{name.slice(0, parts.start)}</span>}
      <span data-name-detail="">{name.slice(parts.start)}</span>
    </span>
  );
}

/** In the much smaller tab strip use a unique project, or what differs among its open tasks. */
export function tabDetails(names: readonly ListedName[]) {
  const projects = new Map<string | undefined, ListedName[]>();
  const details = new Map<string, string>();
  if (names.length < 2) return details;
  for (const item of names) {
    const peers = projects.get(item.project);
    if (peers) peers.push(item);
    else projects.set(item.project, [item]);
  }
  for (const [project, peers] of projects) {
    const [first] = peers;
    if (first && project && peers.length === 1 && first.name.length > OPENING) {
      details.set(first.id, project);
    } else {
      const parts = similarNames(peers);
      for (const { id, name } of peers) {
        const start = parts.get(id)?.start;
        if (start) details.set(id, name.slice(start).trimStart());
      }
    }
  }
  return details;
}
