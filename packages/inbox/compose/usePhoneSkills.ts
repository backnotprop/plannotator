import { useState, type RefObject } from 'react';
import { fetchSkillCatalog, getCachedSkillCatalog } from '@plannotator/ui/utils/skillCatalog';

/** A phone's Skills button, as the reply box has it: it types the `/` the skill list opens on (moved out of ComposeDialog.tsx). */
export function usePhoneSkills(textRef: RefObject<HTMLTextAreaElement | null>, say: (words: string) => void, scoped: boolean) {
  const [noSkills, setNoSkills] = useState(false);
  const openSkills = () => {
    const field = textRef.current;
    if (!field) return;
    const slash = () => {
      if (textRef.current !== field) return;
      field.focus();
      const at = field.selectionStart ?? field.value.length;
      document.execCommand('insertText', false, at === 0 || /\s$/.test(field.value.slice(0, at)) ? '/' : ' /');
    };
    const none = () => {
      setNoSkills(true);
      say('No skills are installed to pick from.');
      setTimeout(() => setNoSkills(false), 2600);
    };
    // Real compose loads its destination's skills once the field sees the trigger, not the open thread's list.
    if (scoped || getCachedSkillCatalog().length > 0) return slash();
    void fetchSkillCatalog().then((catalog) => (catalog.length > 0 ? slash() : none()));
  };
  return { noSkills, openSkills };
}
