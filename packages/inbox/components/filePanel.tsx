import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode, type RefObject } from 'react';

// A choice belongs to this window. Opening another file uses it, without toggling
// a second viewer already open in split view or persisting across reloads.
const FilePanelChoice = createContext<RefObject<boolean> | null>(null);

export function FilePanels({ children }: { children: ReactNode }) {
  const choice = useRef(false);
  return <FilePanelChoice.Provider value={choice}>{children}</FilePanelChoice.Provider>;
}

export function useFilePanel(file: string, focus: string | null, setToolbar?: (state: 'pinned') => void) {
  const [selectedId, setSelectedId] = useState(focus);
  useEffect(() => {
    setSelectedId(focus);
    if (focus) setToolbar?.('pinned');
  }, [file, focus, setToolbar]);
  const local = useRef(false);
  const choice = useContext(FilePanelChoice) ?? local;
  const [panel, setPanel] = useState(() => ({ file, focus, open: !!focus || choice.current }));
  if (panel.file !== file || panel.focus !== focus) {
    // Following a comment reveals that card only. It isn't a new default.
    setPanel({ file, focus, open: !!focus || (panel.file === file ? panel.open : choice.current) });
  }
  const show = useCallback((open: boolean) => setPanel({ file, focus, open }), [file, focus]);
  // A mark is a one-time reveal like a link. Saving a drawing only selects it.
  const selectMark = useCallback((id: string | null) => {
    setSelectedId(id);
    if (id) {
      setToolbar?.('pinned');
      show(true);
    }
  }, [setToolbar, show]);
  const choose = (open: boolean) => {
    choice.current = open;
    show(open);
  };
  return { open: panel.open, show, choose, selectedId, setSelectedId, selectMark };
}
