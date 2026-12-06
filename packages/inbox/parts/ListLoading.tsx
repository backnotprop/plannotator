/**
 * The list column until the first list lands: a quiet "Loading the list…" (it fades in after 600 ms, so a fast read
 * flashes nothing), and the failure in its place once it shows (firstListRead.ts `listFailureShows`).
 */
export function ListLoading({ error }: { error: string | null }) {
  if (error) return <div className="ib-error" style={{ padding: 22 }}>{error}</div>;
  return (
    <p className="ib-pwait-line" role="status" data-list-loading="" style={{ padding: 22 }}>
      Loading the list…
    </p>
  );
}
