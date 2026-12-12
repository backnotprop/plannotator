import type { HTMLAttributes, ReactNode } from 'react';

type DataProps = HTMLAttributes<HTMLElement> & Record<`data-${string}`, string | undefined>;

/**
 * The plan cards' shared look (swarm/swarmPlan.css): the gradient band (a mark, the title, one line of state, a count
 * at the right), the plan in a line, the card's own rows, and a foot. Swarm's plan (swarm/SwarmPlanCard.tsx) and an
 * agent's plan to start (plan/PlanCard.tsx) each feed it their own words and rows, as the ghost pane took a second
 * source (#4838): the DOM is Swarm's as it was.
 */
export function PlanCardFrame({
  label,
  section,
  className,
  mark,
  title,
  status,
  statusProps,
  count,
  countProps,
  summary,
  summaryProps,
  children,
  foot,
  bandEnd,
}: {
  /** After the count, at the band's right end (the plan card's Expand all, its fold-back chevron). */
  bandEnd?: ReactNode;
  label: string;
  section?: DataProps;
  className?: string;
  mark: ReactNode;
  title: string;
  status: ReactNode;
  statusProps?: DataProps;
  count?: ReactNode;
  countProps?: DataProps;
  summary?: ReactNode;
  summaryProps?: DataProps;
  children?: ReactNode;
  foot?: ReactNode;
}) {
  return (
    <section className={className ? `ib-swarm-plan ${className}` : 'ib-swarm-plan'} aria-label={label} {...section}>
      <div className="ib-sp-band">
        <span className="ib-sp-mark" aria-hidden="true">
          {mark}
        </span>
        <span className="ib-sp-title">{title}</span>
        <span className="ib-sp-status" {...statusProps}>
          {status}
        </span>
        {count != null && (
          <span className="ib-sp-count" {...countProps}>
            {count}
          </span>
        )}
        {bandEnd}
      </div>
      {summary != null && summary !== '' && (
        <p className="ib-sp-sum" dir="auto" {...summaryProps}>
          {summary}
        </p>
      )}
      {children}
      {foot}
    </section>
  );
}
