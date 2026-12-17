/** PROTOTYPE: back and next in the Decide page's bottom bar, where Later was. */
import { Tip } from '../components/Tip';
import { Icon } from '../icons';

export function DecideSteps({ back, next, disabled }: { back?: () => void; next?: () => void; disabled?: boolean }) {
  return <>
    <Tip content="Back"><button type="button" className="ib-iconbtn ib-decide-step" aria-label="Back" disabled={!back || disabled} onClick={back}><Icon name="back" size={17} /></button></Tip>
    <Tip content="Next"><button type="button" className="ib-iconbtn ib-decide-step" aria-label="Next" disabled={!next || disabled} onClick={next}><Icon name="chevR" size={17} /></button></Tip>
  </>;
}
