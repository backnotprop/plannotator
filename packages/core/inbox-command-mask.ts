const privateField = /(?:auth(?:orization)?|cookie|key(?:[-_]id)?|pass(?:word|wd|phrase)?|pw|secret|tokens?|credentials?|signature)\d*$/i;
const privateFlag = /(?:^|[-_])(?:user|header|oauth2-bearer)$/i;
// Their -p takes a password, never a port or a path (redis-cli's is -a).
const passwordTool = /\b(?:mysql(?:admin|dump)?|mariadb(?:-dump)?|sshpass|(?:docker|podman|nerdctl|buildah|skopeo|oras|helm\s+registry|az)(?:\.exe)?\s+login)(?:\.exe)?\b/i;
const redisTool = /\bredis-cli\b/i;
const ghSecret = /\bgh\s+secret\s+set\b/i;
function privateOption(name: string): boolean {
  // Keep compact names like apiKey covered. Inside a longer name match only whole
  // parts, so TOKEN_GITHUB is private while --author and --user-data stay readable.
  return privateField.test(name) || (name.startsWith("--") && privateFlag.test(name))
    || name.split(/[-_.]/).some(part => part.search(privateField) === 0);
}

/**
 * Keep the rest of a command when the credential occupies a single clear shell word.
 * Short flags depend on the tool: grep -H and git -p are not credentials.
 */
function maskArguments(text: string): string {
  const password = passwordTool.test(text);
  const redis = redisTool.test(text);
  const curl = /\bcurl\b/i.test(text);
  const secret = ghSecret.test(text);
  const argument = new RegExp(String.raw`(^|[\s;&|])([\w.-]+=|--[\w.-]+\s+|-${redis ? "[pa]" : "p"}\s*|-[a-zA-Z]*[ubH]\s*)('[^']*'|"[^"\\]*"|[\w./:@+%=-]+)(?=$|[\s;&|])`, "g");
  return text.replace(argument, (word, before: string, option: string, value: string) => {
    const name = option.trimEnd().replace(/=$/, "");
    if (/^(?:basic|bearer)$|:$/i.test(value)) return word;
    // --env=API_KEY=… and --from-literal=pw=…: the private name is in the value.
    const inner = value.replace(/^["']/, "").match(/^([\w.-]+)=/)?.[1];
    if (inner && privateOption(inner) && !privateOption(name)) return `${before}${option}[hidden]`;
    const sensitive = privateOption(name) || (password && name === "-p") || (redis && name === "-a")
      || (curl && /^-[a-zA-Z]*[ubH]$/.test(name)) || (secret && (name === "--body" || name === "-b"));
    return sensitive ? `${before}[hidden]` : word;
  });
}

/**
 * A command line with its credentials hidden, for every one-line preview of it. Scan before shortening. When quoting or
 * the end of a credential is unclear, hide the remainder.
 */
export function inboxMaskCredentials(text: string): string {
  const urls = text
    .replace(/(\b[a-z][a-z0-9+.-]*:\/\/)[^\s/?#]*@/gi, "$1")
    // Webhook and bot URLs carry their secret in the path.
    .replace(/\b[a-z][a-z0-9+.-]*:\/\/[^\s"'\\?#]+/gi, (url) => url.replace(/^([^/]+\/\/(?:hooks\.[^/]+\/|api\.telegram\.org\/bot)|^[^/]+\/\/[^/]+(?:\/[^/]+)*?\/webhooks?[\w-]*\/).*/i, "$1[hidden]"))
    .replace(/(^|\s)(["']?)([a-z][a-z0-9+.-]*:\/\/[^\s"'\\?#]+)[?#][^\s"'\\]*\2(?=$|\s)/gi, "$1$2$3…$2");
  const line = maskArguments(urls);
  const markers = [
    // Queries and fragments, including unkeyed values on signed URLs.
    /:\/\/|\b(?:curl|wget|http|https|gh\s+api)\b/i.test(line) ? /[?#]/ : /[?#](?=[^\s]*=)/,
    /\b(?:bearer|basic)\s+/i,
    /(?:^|\s)-H(?=\s*["']?[\w-]+\s*:)/,
    // Token shapes, including the GitHub and GitLab prefixes used by cf-ready's log filter.
    /\b(?:gh[pousr]_|github_pat_|glpat-|gldt-|glrt-|glptt-|xox[baprs]-|(?:sk|pk|rk)[-_]|npm_|hf_|AIza|AKIA|ASIA|ya29\.|eyJ[\w-]+\.)[\w-]+/i,
    // An AWS secret key: 40 characters of base64, with no name before it.
    /(?<![\w/+=.~-])(?=[A-Za-z0-9/+]*[A-Z])(?=[A-Za-z0-9/+]*[a-z])(?=[A-Za-z0-9/+]*\d)[A-Za-z0-9+][A-Za-z0-9/+]{39}(?![\w/+=.-])/,
  ];
  if (/\bcurl\b/i.test(line)) markers.push(/(?:^|\s)-[a-zA-Z]*[ubH]/);
  if (passwordTool.test(line)) markers.push(/(?:^|\s)-p/);
  if (redisTool.test(line)) markers.push(/(?:^|\s)-a/);
  if (ghSecret.test(line)) markers.push(/(?:^|\s)(?:--body|-b)(?=[\s=]|$)/);
  let end = line.length;
  for (const pattern of markers) {
    const at = line.search(pattern);
    if (at >= 0) end = Math.min(end, at);
  }
  // Check each long word once. A long lower-case, hyphenated script name is common, and so is a commit id after git.
  const git = /\bgit\b/.test(line);
  for (const word of line.matchAll(/[a-zA-Z0-9_+-]{40,}/g)) {
    if (git && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(word[0])) continue;
    if (/[A-Z0-9_+]/.test(word[0]) || /[a-z0-9_+]{40}/i.test(word[0])) {
      end = Math.min(end, word.index!);
      break;
    }
  }
  // A setting given as a name and then its value: git config user.password …, aws configure set aws_secret_access_key ….
  for (const part of line.matchAll(/[^;&|]+/g)) {
    const words = [...part[0].matchAll(/\S+/g)];
    const verb = words.findIndex((word) => /^(?:config|configure|set|config:set)$/i.test(word[0]));
    if (verb < 0) continue;
    const at = words.slice(verb + 1).findIndex((word, i, rest) => {
      const name = word[0].replace(/^["']|["']$/g, "");
      const tail = name.match(/(?<![\w.-])[\w.-]+$/)?.[0];
      return !!rest[i + 1] && !name.startsWith("-") && !name.includes("=") && !rest[i + 1]![0].startsWith("-") && !!tail && privateOption(tail);
    });
    if (at >= 0) end = Math.min(end, part.index! + words[verb + 1 + at + 1]!.index!);
  }
  // Environment assignments, headers and JSON fields. A name alone (printenv API_KEY) is fine.
  for (const field of line.matchAll(/(?<![\w.-])([\w.-]+)["']?\s*[:=]|--[\w.-]+/g)) {
    const name = field[1] ?? field[0];
    if (privateOption(name)) {
      end = Math.min(end, field.index!);
      break;
    }
  }
  if (end === line.length) return line;
  const prefix = line.slice(0, end).trimEnd();
  return prefix ? `${prefix} [hidden]` : "[hidden]";
}
