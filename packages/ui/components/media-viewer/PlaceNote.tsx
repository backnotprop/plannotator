/** The small box over a comment's pin when it is pointed at or has the keyboard's focus: its words, and when it was sent. Its parent is a `group/pin`. */
export function PlaceNote({ text, sent, left, below }: { text?: string; sent?: string; left: boolean; below: boolean }) {
  if (!text && !sent) return null;
  return (
    <span
      className={`pointer-events-none absolute z-10 w-max max-w-[260px] rounded-lg bg-popover px-2.5 py-2 text-left text-[12.5px] font-normal leading-snug text-popover-foreground opacity-0 shadow-xl ring-1 ring-foreground/10 transition-opacity duration-150 ease-out [@media(hover:hover)]:group-hover/pin:opacity-100 group-focus-visible/pin:opacity-100 ${left ? 'right-0' : 'left-0'} ${below ? 'top-full mt-2' : 'bottom-full mb-2'}`}
      data-place-note=""
    >
      {text && <span className="line-clamp-4 break-words">{text}</span>}
      {sent && <span className="block text-[11.5px] text-muted-foreground">Sent {sent.replace(/^(Today|Yesterday)/, (day) => day.toLowerCase())}</span>}
    </span>
  );
}

/** A sent comment's pin, in a `group/pin`. */
export function SentDot({ selected }: { selected: boolean }) {
  return (
    <span className={`pointer-events-none absolute inset-[3px] rounded-full bg-primary shadow-[0_0_0_1.5px_white,0_0_0_2px_rgb(0_0_0/0.25),0_1px_3px_rgb(0_0_0/0.35)] transition-transform duration-150 ease-out group-hover/pin:scale-125 motion-reduce:transition-none ${selected ? 'scale-125 outline-2 outline-offset-[3px] outline-primary' : ''}`} />
  );
}
