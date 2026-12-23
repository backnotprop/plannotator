import React from 'react';

/** The Comment tool's mark: a pin as it stands on the image, its corner on the spot. */
export const CommentPinIcon: React.FC<{ size?: number }> = ({ size = 15 }) => (
  <svg viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M4.5 19.5V12A7.5 7.5 0 1 1 12 19.5H4.5Z" />
    <path d="M12 9v6M9 12h6" />
  </svg>
);
