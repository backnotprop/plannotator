const inJson = (path: string) => JSON.stringify(path).slice(1, -1);
const literal = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const NOT_ANOTHER_NAME = "(?![A-Za-z0-9_-]|\\.[A-Za-z0-9])";
const SEPARATOR = "(?:\\\\\\\\|/)";
const NAME = "[^\\\\/:*?\"<>|\\s]+";

export function boatFolderSwap(here: string, there: string, windows = process.platform === "win32"): { toHere(text: string): string; toThere(text: string): string } {
  const plain = (from: string, to: string) => {
    const found = new RegExp(`${literal(inJson(from))}${NOT_ANOTHER_NAME}`, "g");
    return (text: string) => text.replace(found, () => inJson(to));
  };
  if (!windows) return { toHere: plain(there, here), toThere: plain(here, there) };
  const rest = `((?:${SEPARATOR}${NAME})*${SEPARATOR}?)`;
  const mine = new RegExp(`${here.split(/[\\/]/).map(literal).join(SEPARATOR)}${NOT_ANOTHER_NAME}${rest}`, "gi");
  const theirs = new RegExp(`${literal(there)}${NOT_ANOTHER_NAME}${rest}`, "g");
  return {
    toHere: (text) => text.replace(theirs, (_, path: string) => inJson(here) + path.replaceAll("/", "\\\\")),
    toThere: (text) => text.replace(mine, (_, path: string) => there + path.replaceAll("\\\\", "/")),
  };
}

export function boatPathInside(path: string, folder: string, windows = process.platform === "win32"): boolean {
  if (!windows) return path === folder || path.startsWith(folder.endsWith("/") ? folder : `${folder}/`);
  const [at, of] = [path, folder].map((one) => one.replaceAll("\\", "/").replace(/\/$/, "").toLowerCase()) as [string, string];
  return at === of || at.startsWith(`${of}/`);
}

export function boatPathThere(path: string, here: string, there: string, windows = process.platform === "win32"): string {
  if (boatPathInside(path, here, windows)) return there + (windows ? path.slice(here.replace(/[\\/]$/, "").length).replaceAll("\\", "/") : path.slice(here.length));
  return windows ? path.replace(/^[A-Za-z]:(?=[\\/])/, "").replaceAll("\\", "/") : path;
}
