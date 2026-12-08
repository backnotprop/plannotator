import React, { lazy, Suspense } from 'react';
import type { GuideOverview as GuideOverviewData } from '@plannotator/core/guide';
import { useGuideHost } from './host';
import { GuideProse } from './GuideProse';
import { renderMarkdownProse } from './renderMarkdownProse';
import type { GuideLinkRenderer } from './renderInlineMarkdown';

const GuideTimeline = lazy(async () => ({ default: (await import('./GuideTimeline')).GuideTimeline }));

/**
 * The agent's overview above the chapters (snapshot format version 2): a few
 * sentences on how the change fits together, with links into code, and
 * optionally one diagram. The diagram is drawn by the host
 * (`GuideHostValue.renderOverviewDiagram`); without one, Mermaid shows as its
 * source and an HTML picture as a short note. No agent markup is ever put in
 * the page here: prose goes through the inline markdown renderer, a diagram's
 * source is text. A timeline (format version 6) sits beside the words on a
 * wide screen and under them on a narrow one.
 */
export const GuideOverview: React.FC<{
  overview: GuideOverviewData;
  renderLink: GuideLinkRenderer;
  /** No "Overview" label above the prose (GuideView `threadHeading`: the host's chapter menu names it). The host styles `gv-` names. */
  plain?: boolean;
}> = ({ overview, renderLink, plain = false }) => {
  const timeline = overview.timeline?.length ? overview.timeline : null;
  const words = <OverviewWords overview={overview} renderLink={renderLink} plain={plain} />;
  if (!timeline) {
    return (
      <section data-guide-overview aria-label="Overview" className={plain ? 'gv-overview' : 'mt-6'}>
        {words}
      </section>
    );
  }
  return (
    <section
      data-guide-overview
      aria-label="Overview"
      className={plain ? 'gv-overview' : 'mt-6 lg:grid lg:grid-cols-[minmax(0,72ch)_minmax(300px,1fr)] lg:gap-x-12'}
    >
      {plain ? words : <div className="min-w-0">{words}</div>}
      <Suspense fallback={null}>
        <GuideTimeline entries={timeline} renderLink={renderLink} plain={plain} />
      </Suspense>
    </section>
  );
};

const OverviewWords: React.FC<{ overview: GuideOverviewData; renderLink: GuideLinkRenderer; plain: boolean }> = ({ overview, renderLink, plain }) => {
  const host = useGuideHost();
  const diagram = overview.diagram;
  const drawn = diagram ? host.renderOverviewDiagram?.(diagram) ?? null : null;
  return (
    <>
      {!plain && <h2 className="text-[11px] font-medium uppercase tracking-wider text-muted-foreground/70">Overview</h2>}
      <GuideProse where={{ kind: 'overview' }}>
        <div className={plain ? 'gv-prose' : 'mt-2 max-w-[72ch] space-y-2.5'}>{renderMarkdownProse(overview.text, { renderLink })}</div>
      </GuideProse>
      {diagram && (
        <div data-guide-overview-diagram={diagram.kind} className="mt-4">
          {drawn ??
            (diagram.kind === 'mermaid' ? (
              <pre className="overflow-x-auto whitespace-pre rounded-md bg-muted/50 p-3 font-mono text-[11px] text-muted-foreground">
                <code>{diagram.source}</code>
              </pre>
            ) : (
              <p className="text-[12px] text-muted-foreground">This guide's overview has a custom picture, which this viewer does not draw.</p>
            ))}
        </div>
      )}
    </>
  );
};
