import { projectNameParts } from '@plannotator/core/inbox-project-labels';
import './projectName.css';

/**
 * A project's name inside a box that cuts its text: the parent folders give way first ("northwind-in…/api"), the
 * folder's own name last. One with no parent is its text alone. `isTextCut` reads the part marked `data-cuts-first`.
 * `aria-label`: two flex items are read with a space between them ("work /api").
 */
export function ProjectName({ name }: { name: string }) {
  const { parents } = projectNameParts(name);
  if (parents === null) return name;
  return (
    <span className="ib-path" aria-label={name}>
      <span data-cuts-first={parents.length > 5 ? 'long' : ''}>{parents}</span>
      <span>{name.slice(parents.length)}</span>
    </span>
  );
}
