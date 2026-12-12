/**
 * Pure tree builder for a list of changed files (a diff), shared by
 * Plannotator's code-review file tree (`packages/review-editor`) and the
 * embeddable `DiffFileTree` component. Browser-safe, no React.
 *
 * Shape rules (the review's, unchanged when this moved here):
 * - folders before files at every level, each group sorted by name
 *   (`localeCompare`);
 * - a folder whose only child is a folder is merged into it
 *   (`packages/app/src`), recursively;
 * - when the whole tree is one root folder holding only files, that folder is
 *   unwrapped and the files sit at the root;
 * - a folder's +/- counts are the sums of everything under it.
 * - one row per path: when a path is a file in one change and a folder in
 *   another (`docs` deleted while `docs/index.md` is added), the folder row
 *   wins and the same-path file stays out of the tree. Callers draw it as a
 *   row of its own (`reviewFiles`' `loose`), because a tree keyed by path,
 *   Pierre's included, cannot hold two rows of the same path.
 */

/** Change status a tree row can show. 'binary' is a host-facing extra; the
 * review's own parser never produces it. */
export type DiffFileTreeStatus = 'added' | 'modified' | 'deleted' | 'renamed' | 'binary';

/** The minimum a file needs to sit in the tree. */
export interface DiffFileTreeFile {
  path: string;
  oldPath?: string;
  status: DiffFileTreeStatus;
  additions: number;
  deletions: number;
}

export interface DiffFileTreeNode<F extends DiffFileTreeFile = DiffFileTreeFile> {
  type: 'file' | 'folder';
  /** Display name: the file name, or the (possibly merged) folder segment(s). */
  name: string;
  /** File: the file's own path. Folder: the full folder path from the root. */
  path: string;
  depth: number;
  /** Index of the file in the input array (file nodes only). */
  fileIndex?: number;
  file?: F;
  children?: DiffFileTreeNode<F>[];
  additions: number;
  deletions: number;
}

interface TrieNode<F> {
  children: Map<string, TrieNode<F>>;
  file?: { index: number; data: F };
}

function buildTrie<F extends DiffFileTreeFile>(files: readonly F[]): TrieNode<F> {
  const root: TrieNode<F> = { children: new Map() };

  for (let i = 0; i < files.length; i++) {
    const segments = files[i].path.split('/').filter(Boolean);
    let current = root;

    for (let j = 0; j < segments.length - 1; j++) {
      if (!current.children.has(segments[j])) {
        current.children.set(segments[j], { children: new Map() });
      }
      current = current.children.get(segments[j])!;
    }

    const fileName = segments[segments.length - 1];
    const existing = current.children.get(fileName);
    if (existing) {
      // One path can be a file in one change and a folder in another (a file
      // replaced by a directory of the same name), so keep the folder it
      // already has too.
      existing.file = { index: i, data: files[i] };
    } else {
      current.children.set(fileName, { children: new Map(), file: { index: i, data: files[i] } });
    }
  }

  return root;
}

function trieToNodes<F extends DiffFileTreeFile>(
  trie: TrieNode<F>,
  parentPath: string,
  depth: number,
): DiffFileTreeNode<F>[] {
  const folders: DiffFileTreeNode<F>[] = [];
  const fileNodes: DiffFileTreeNode<F>[] = [];

  for (const [name, child] of trie.children) {
    const fullPath = parentPath ? `${parentPath}/${name}` : name;

    // A node that is a file and a folder at once (a file replaced by a
    // directory of the same name) gets the folder row only: a tree keyed by
    // path cannot hold both, and the folder keeps every file beneath it
    // reachable. The same-path file stays out of the tree, so the caller draws
    // it after the tree as a row of its own.
    const children = child.children.size > 0 ? trieToNodes(child, fullPath, depth + 1) : undefined;

    if (child.file && !children) {
      fileNodes.push({
        type: 'file',
        name,
        path: child.file.data.path,
        depth,
        fileIndex: child.file.index,
        file: child.file.data,
        additions: child.file.data.additions,
        deletions: child.file.data.deletions,
      });
    }

    if (!child.file || children) {
      const descendants = children ?? [];
      folders.push({
        type: 'folder',
        name,
        path: fullPath,
        depth,
        children: descendants,
        additions: descendants.reduce((s, c) => s + c.additions, 0),
        deletions: descendants.reduce((s, c) => s + c.deletions, 0),
      });
    }
  }

  folders.sort((a, b) => a.name.localeCompare(b.name));
  fileNodes.sort((a, b) => a.name.localeCompare(b.name));

  return [...folders, ...fileNodes];
}

function collapseSingleChild<F extends DiffFileTreeFile>(nodes: DiffFileTreeNode<F>[]): DiffFileTreeNode<F>[] {
  return nodes.map(node => {
    if (node.type !== 'folder' || !node.children) return node;

    let current = node;
    while (
      current.children &&
      current.children.length === 1 &&
      current.children[0].type === 'folder'
    ) {
      const child = current.children[0];
      current = {
        ...child,
        name: `${current.name}/${child.name}`,
        depth: node.depth,
      };
    }

    return {
      ...current,
      children: current.children ? collapseSingleChild(fixDepths(current.children, node.depth + 1)) : undefined,
    };
  });
}

function fixDepths<F extends DiffFileTreeFile>(nodes: DiffFileTreeNode<F>[], depth: number): DiffFileTreeNode<F>[] {
  return nodes.map(node => ({
    ...node,
    depth,
    children: node.children ? fixDepths(node.children, depth + 1) : undefined,
  }));
}

export function buildDiffFileTree<F extends DiffFileTreeFile>(files: readonly F[]): DiffFileTreeNode<F>[] {
  if (files.length === 0) return [];

  const trie = buildTrie(files);
  let tree = trieToNodes(trie, '', 0);
  tree = collapseSingleChild(tree);

  // Flat fallback: if the tree is a single root folder with only file children, unwrap it
  if (
    tree.length === 1 &&
    tree[0].type === 'folder' &&
    tree[0].children?.every(c => c.type === 'file')
  ) {
    return fixDepths(tree[0].children!, 0);
  }

  return tree;
}

/** Every proper ancestor folder path of a file path (`a/b/c.ts` → `a`, `a/b`).
 * A merged folder's path is one of these, so expanding them all reveals the file. */
export function getAncestorPaths(filePath: string): string[] {
  const segments = filePath.split('/').filter(Boolean);
  const paths: string[] = [];
  for (let i = 1; i < segments.length; i++) {
    paths.push(segments.slice(0, i).join('/'));
  }
  return paths;
}

/** File indexes in the order the tree renders them (ignores collapse state). */
export function getVisualFileOrder<F extends DiffFileTreeFile>(nodes: DiffFileTreeNode<F>[]): number[] {
  const order: number[] = [];
  for (const node of nodes) {
    if (node.type === 'file' && node.fileIndex != null) {
      order.push(node.fileIndex);
    } else if (node.children) {
      order.push(...getVisualFileOrder(node.children));
    }
  }
  return order;
}

export function getAllFolderPaths<F extends DiffFileTreeFile>(nodes: DiffFileTreeNode<F>[]): string[] {
  const paths: string[] = [];
  for (const node of nodes) {
    if (node.type === 'folder') {
      paths.push(node.path);
      if (node.children) {
        paths.push(...getAllFolderPaths(node.children));
      }
    }
  }
  return paths;
}
