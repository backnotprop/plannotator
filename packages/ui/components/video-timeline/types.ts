/** A comment on the film, as the strip marks it. */
export interface FilmComment {
  id: string;
  /** Seconds from the start. */
  time: number;
  /** Where its stretch ends; absent: a moment. */
  end?: number | null;
  /** The writer's initial, in the bubble. */
  initial: string;
  /** What the marker is called ("Your comment at 1:42"). */
  label: string;
  text?: string;
  active?: boolean;
  /** When it was sent: a small quiet dot. */
  sent?: string;
}

/** The moment a comment being written is on, and where its stretch ends when it has one. */
export interface FilmDraft {
  start: number;
  end: number | null;
}
