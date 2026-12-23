import { lazyPart } from '../lazyParts';

const tour = () => import('./Tour');
const Main = lazyPart(() => tour().then((mod) => ({ default: mod.TourMain })));
const Coach = lazyPart(() => tour().then((mod) => ({ default: mod.TourCoach })));

export const TourMain = Main.Part;
export const TourCoach = Coach.Part;
/** Loaded with the tour's content (loadTour), so they draw at once when it shows. */
export const loadTourParts = () => Promise.all([Main.preload(), Coach.preload()]);
