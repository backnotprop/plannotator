const split = (text: string, pattern: RegExp | string) => {
  let at = 0;

  return text.split(pattern).map((part, index) => {
    const key = at;

    at += part.length + 1;

    return { part, key, marked: index % 2 === 1 };
  });
};

const Plain = ({ text }: { text: string }) =>
  split(text, /(#\d+)/u).map(({ part, key, marked }) =>
    marked ? (
      <span key={key} className="pn-space-ref">
        {part}
      </span>
    ) : (
      <span key={key}>{part}</span>
    ),
  );

/** Agent-written text: `code` in mono, #123 in the accent. */
export const SpaceText = ({ text }: { text: string }) =>
  split(text, "`").map(({ part, key, marked }) =>
    marked ? (
      <span key={key} className="pn-space-code">
        {part}
      </span>
    ) : (
      <Plain key={key} text={part} />
    ),
  );
