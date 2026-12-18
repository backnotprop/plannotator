import { useCallback, useLayoutEffect, useMemo, useRef } from 'react';
import {
  AnnotationCard,
  type AnnotationCardProps,
  type AnnotationCardShownParts,
} from '@plannotator/ui/components/AnnotationCard';
import type { Annotation } from '@plannotator/ui/types';

const NO_TEXT: AnnotationCardShownParts = { text: false };

/**
 * Compile-only proof that a host can lay one card out itself: slots, no words (a Global comment included), a role,
 * a measured height. The role is one that may hold the card's buttons (the default "button" wraps them), and the
 * card keeps a tabIndex: Enter and Space select it only while the card itself has focus.
 */
export function PublishedAnnotationCardConsumer({
  annotation,
  selected,
  onSelectThread,
  onHeight,
}: {
  annotation: Annotation;
  selected: boolean;
  onSelectThread: (id: string) => void;
  onHeight: (id: string, height: number) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const onSelect = useCallback(() => onSelectThread(annotation.id), [annotation.id, onSelectThread]);
  const header = useMemo(() => <button type="button">Edit</button>, []);
  const body = useMemo(() => <p>{annotation.text}</p>, [annotation.text]);
  const footer = useMemo(() => <button type="button">Reply</button>, []);
  const rootAria = useMemo(() => ({ 'aria-label': `Comment by ${annotation.author ?? 'someone'}` }), [annotation.author]);
  useLayoutEffect(() => {
    if (ref.current) onHeight(annotation.id, ref.current.offsetHeight);
  });
  const props: AnnotationCardProps = {
    annotation,
    isSelected: selected,
    onSelect,
    header,
    body,
    footer,
    parts: NO_TEXT,
    bodyOnGlobal: true,
    role: 'group',
    tabIndex: 0,
    rootAria,
  };
  return (
    <li>
      <AnnotationCard ref={ref} {...props} />
    </li>
  );
}
