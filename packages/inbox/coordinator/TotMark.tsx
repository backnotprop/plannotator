/**
 * A picked Tot as a message's mark (CoordinatorStillFace.tsx `CoordinatorNoteMark`): still, and bare as its other faces are, so no tile. In the coordinator's chunk with the
 * pictures (totman.ts), so the window's first load carries none.
 */
import type { CoordinatorTot } from '../../shared/inbox/coordinator-tot';
import { BoatBadge } from '../agents/boatMark';
import { TOT_ART } from './totman';

const FILL = { width: '100%', height: '100%' };

export function TotMark({ tot, big, onBoat }: { onBoat?: boolean; tot: CoordinatorTot; big?: boolean }) {
  return (
    <span className={`ib-mk${big ? ' ib-big' : ''}`} style={{ background: 'none' }} data-co-tot={tot}>
      <img alt="" draggable={false} src={TOT_ART[tot]} style={FILL} />
      {onBoat && <BoatBadge />}
    </span>
  );
}
