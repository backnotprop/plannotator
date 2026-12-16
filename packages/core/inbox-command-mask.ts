const privateField = /(?:auth(?:orization)?|cookie|key(?:[-_]id)?|pass(?:word|wd|phrase)?|secret|tokens?|credentials?|signature)\d*$/i;
const privateFlag = /(?:^|[-_])(?:user|header|oauth2-bearer)$/i;
const passwordTool = /\b(?:mysql(?:admin|dump)?|mariadb(?:-dump)?|sshpass)(?:\.exe)?\b/i;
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
  const curl = /\bcurl\b/i.test(text);
  const argument = /(^|[\s;&|])([\w.-]+=|--[\w.-]+\s+|-p\s*|-[a-zA-Z]*[ubH]\s*)('[^']*'|"[^"\\]*"|[\w./:@+%=-]+)(?=$|[\s;&|])/g;
  return text.replace(argument, (word, before: string, option: string, value: string) => {
    const name = option.trimEnd().replace(/=$/, "");
    const sensitive = privateOption(name) || (password && name === "-p") || (curl && /^-[a-zA-Z]*[ubH]$/.test(name));
    if (!sensitive || /^(?:basic|bearer)$|:$/i.test(value)) return word;
    return `${before}[hidden]`;
  });
}

/**
 * A command line with its credentials hidden, for every one-line preview of it. Scan before shortening. When quoting or
 * the end of a credential is unclear, hide the remainder.
 */
export function inboxMaskCredentials(text: string): string {
  const urls = text
    .replace(/(\b[a-z][a-z0-9+.-]*:\/\/)[^\s/?#]*@/gi, "$1")
    .replace(/(^|\s)(["']?)([a-z][a-z0-9+.-]*:\/\/[^\s"'\\?#]+)[?#][^\s"'\\]*\2(?=$|\s)/gi, "$1$2$3…$2");
  const line = maskArguments(urls);
  const markers = [
    // Queries and fragments, including unkeyed values on signed URLs.
    /:\/\/|\b(?:curl|wget|http|https|gh\s+api)\b/i.test(line) ? /[?#]/ : /[?#](?=[^\s]*=)/,
    /\b(?:bearer|basic)\s+/i,
    /(?:^|\s)-H(?=\s*["']?[\w-]+\s*:)/,
    // Token shapes, including the GitHub and GitLab prefixes used by cf-ready's log filter.
    /\b(?:gh[pousr]_|github_pat_|glpat-|gldt-|glrt-|glptt-|xox[baprs]-|(?:sk|pk|rk)[-_]|npm_|hf_|AIza|AKIA|ASIA|ya29\.|eyJ[\w-]+\.)[\w-]+/i,
    /[a-z0-9_+]{40,}/i,
  ];
  if (/\bcurl\b/i.test(line)) markers.push(/(?:^|\s)-[a-zA-Z]*[ubH]/);
  if (passwordTool.test(line)) markers.push(/(?:^|\s)-p/);
  let end = line.length;
  for (const pattern of markers) {
    const at = line.search(pattern);
    if (at >= 0) end = Math.min(end, at);
  }
  // Check each long word once. A long lower-case, hyphenated script name is common.
  for (const word of line.matchAll(/[a-zA-Z0-9_+-]{40,}/g)) {
    if (/[A-Z0-9_+]/.test(word[0])) {
      end = Math.min(end, word.index!);
      break;
    }
  }
  // Environment assignments, headers and JSON fields. A name alone (printenv API_KEY) is fine.
  for (const field of line.matchAll(/(?:^|[^\w.-])([\w.-]+)["']?\s*[:=]|--[\w.-]+/g)) {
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
