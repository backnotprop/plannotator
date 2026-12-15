import { createContext, useContext, useRef, useState, type ReactNode, type RefObject } from 'react';

// A choice belongs to this window. Opening another file uses it, without toggling
// a second viewer already open in split view or persisting across reloads.
const FilePanelChoice = createContext<RefObject<boolean> | null>(null);

export function FilePanels({ children }: { children: ReactNode }) {
  const choice = useRef(false);
  return <FilePanelChoice.Provider value={choice}>{children}</FilePanelChoice.Provider>;
}

export function useFilePanel(file: string, focus: string | null) {
  const local = useRef(false);
  const choice = useContext(FilePanelChoice) ?? local;
  const [panel, setPanel] = useState(() => ({ file, focus, open: !!focus || choice.current }));
  if (panel.file !== file || panel.focus !== focus) {
    // Following a comment reveals that card only. It isn't a new default.
    setPanel({ file, focus, open: !!focus || (panel.file === file ? panel.open : choice.current) });
  }
  const show = (open: boolean) => setPanel({ file, focus, open });
  const choose = (open: boolean) => {
    choice.current = open;
    show(open);
  };
  return { open: panel.open, show, choose };
}
