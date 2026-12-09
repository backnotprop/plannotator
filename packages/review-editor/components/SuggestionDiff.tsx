import React from 'react';

/** Renders original vs suggested code as inline diff lines (git-style) */
export const SuggestionDiff: React.FC<{ original: string; suggested: string }> = ({ original, suggested }) => {
  const oldLines = original.split('\n');
  // STUDY (#4797): an empty suggestion over original lines is a removal.
  const isRemoval = suggested === '';
  const newLines = isRemoval ? [] : suggested.split('\n');

  return (
    <div className={`suggestion-diff${isRemoval ? ' removal' : ''}`}>
      <div className="suggestion-diff-inner">
        {oldLines.map((line, i) => (
          <div key={`del-${i}`} className="suggestion-diff-line removed">
            <span className="suggestion-diff-indicator">{'\u2212'}</span>
            {isRemoval ? (
              <span className="suggestion-diff-content">
                {line.match(/^\s*/)![0]}
                <span className="suggestion-diff-struck">{line.trimStart() || ' '}</span>
              </span>
            ) : (
              <span className="suggestion-diff-content">{line || ' '}</span>
            )}
          </div>
        ))}
        {newLines.map((line, i) => (
          <div key={`add-${i}`} className="suggestion-diff-line added">
            <span className="suggestion-diff-indicator">+</span>
            <span className="suggestion-diff-content">{line || ' '}</span>
          </div>
        ))}
      </div>
    </div>
  );
};
