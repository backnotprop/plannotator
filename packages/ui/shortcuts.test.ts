import { describe, expect, it } from 'bun:test';
import { annotateSettingsShortcutRegistry, planEditorShortcuts, planReviewSettingsShortcutRegistry } from '../editor/shortcuts';
import { reviewSettingsShortcutRegistry } from '../review-editor/shortcuts';
import {
  annotationModeShortcuts,
  createShortcutRegistry,
  decisionControlShortcuts,
  defineShortcutScope,
  dispatchShortcutEvent,
  formatShortcutBindingText,
  formatShortcutBindingTokens,
  getShortcut,
  listRegistryShortcuts,
  listRegistryShortcutSections,
  matchesKeyName,
  matchesShortcutBinding,
  parseDoubleTapBinding,
  validateShortcutRegistry,
} from './shortcuts';

describe('shortcuts', () => {
  it('formats bindings for docs and keycaps', () => {
    expect(formatShortcutBindingText('Mod+Enter')).toBe('Cmd/Ctrl+Enter');
    expect(formatShortcutBindingText('Alt hold')).toBe('Hold Alt');
    expect(formatShortcutBindingText('Alt Alt')).toBe('Double-tap Alt');
    expect(formatShortcutBindingText('Alt Alt', 'mac')).toBe('Double-tap Option');
    expect(formatShortcutBindingTokens('Mod+Enter', 'mac')).toEqual(['⌘', '⏎']);
    expect(formatShortcutBindingTokens('Mod+Enter', 'non-mac')).toEqual(['Ctrl', '↵']);
    expect(formatShortcutBindingTokens('Alt Alt', 'mac')).toEqual(['⌥', '×2']);
    expect(formatShortcutBindingTokens('Alt Alt', 'non-mac')).toEqual(['Alt', '×2']);
  });

  it('validates duplicate scope ids and non-normalized tokens', () => {
    const duplicateScope = defineShortcutScope({
      id: 'dup',
      title: 'Duplicate',
      shortcuts: {
        submit: {
          description: 'Submit',
          bindings: ['Mod+Enter'],
          section: 'Actions',
        },
      },
    });

    const badScope = defineShortcutScope({
      id: 'bad',
      title: 'Bad',
      shortcuts: {
        broken: {
          description: 'Broken',
          bindings: ['Cmd+Enter'],
          section: 'Actions',
        },
        missingCopy: {
          description: '',
          bindings: ['Mod+C'],
          section: '',
        },
      },
    });

    const errors = validateShortcutRegistry([duplicateScope, duplicateScope, badScope]);

    expect(errors).toContain('Duplicate shortcut scope id: dup');
    expect(errors.some(error => error.includes('Cmd'))).toBe(true);
    expect(errors).toContain('Shortcut bad.missingCopy is missing a section.');
    expect(errors).toContain('Shortcut bad.missingCopy is missing a description.');
    expect(() => createShortcutRegistry([duplicateScope, duplicateScope])).toThrow();
  });

  it('lists plan review, annotate, and review sections from assembled registries', () => {
    const planReviewSections = listRegistryShortcutSections(planReviewSettingsShortcutRegistry);
    const annotateSections = listRegistryShortcutSections(annotateSettingsShortcutRegistry);
    const reviewSections = listRegistryShortcutSections(reviewSettingsShortcutRegistry);

    expect(planReviewSections.map(section => section.title)).toEqual([
      'Actions',
      'View',
      'Input Method',
      'Annotations',
      'Vim Document Navigation',
      'Vim Text Navigation',
      'Vim Annotation Actions',
      'Image Annotator',
      'History',
    ]);

    expect(annotateSections.map(section => section.title)).toEqual([
      'Actions',
      'Sidebar',
      'View',
      'Input Method',
      'Annotations',
      'Vim Document Navigation',
      'Vim Text Navigation',
      'Vim Annotation Actions',
      'Image Annotator',
      'History',
    ]);

    expect(getShortcut(planReviewSettingsShortcutRegistry, 'plan-review-editor-settings', 'submitPlan')?.description).toBe('Approve / Send feedback');
    expect(getShortcut(planReviewSettingsShortcutRegistry, 'plan-review-editor-settings', 'submitAnnotations')).toBeUndefined();
    // Fact-guard, not a prose pin: the annotate registry's submit action must
    // describe the adaptive Done/Send primary (distinct from plan review's).
    expect(getShortcut(annotateSettingsShortcutRegistry, 'annotate-editor-settings', 'submitAnnotations')?.description).toContain('Done / Send feedback');
    expect(getShortcut(annotateSettingsShortcutRegistry, 'annotate-editor-settings', 'submitPlan')).toBeUndefined();
    expect(getShortcut(annotateSettingsShortcutRegistry, 'annotate-sidebar', 'toggleContents')?.description).toBe('Toggle Contents sidebar');

    expect(reviewSections.map(section => section.title)).toEqual([
      'Actions',
      'Search',
      'Layout',
      'File Actions',
      'File Navigation',
      'History',
      'Guided Review',
      'Go to',
      'Call tree',
      'All-Files View',
      'Markdown Files',
      'Annotations',
      'Suggestion Editor',
      'AI Assistant',
      'PR Comments',
    ]);
  });

  // The focus-mode toggle collapses both side panels at once. It has to exist
  // on BOTH plan surfaces (they render the same panels), and its binding has to
  // stay the only claim on `Mod+.` there — a second claimant would double-fire,
  // since the dispatcher has no cross-scope arbitration.
  it('binds focus mode once on every plan surface', () => {
    for (const registry of [planReviewSettingsShortcutRegistry, annotateSettingsShortcutRegistry]) {
      expect(getShortcut(registry, 'document-view', 'toggleFocusMode')?.bindings).toEqual(['Mod+.']);

      const claimants = listRegistryShortcuts(registry)
        .filter(entry => entry.bindings.includes('Mod+.'))
        .map(entry => `${entry.scopeId}.${entry.actionId}`);
      expect(claimants).toEqual(['document-view.toggleFocusMode']);
    }
  });

  // Change navigation (#1543) is N / Shift+N in both review views. `P` is the
  // Markdown view key, so previous-change must never be P; and with no
  // cross-scope arbitration a second claimant on either key would double-fire.
  it('binds next / previous change once, to N and Shift+N, clear of the Markdown P', () => {
    expect(getShortcut(reviewSettingsShortcutRegistry, 'review-editor', 'nextChange')?.bindings).toEqual(['N']);
    expect(getShortcut(reviewSettingsShortcutRegistry, 'review-editor', 'prevChange')?.bindings).toEqual(['Shift+N']);
    const claimants = (binding: string) => listRegistryShortcuts(reviewSettingsShortcutRegistry)
      .filter(entry => entry.bindings.includes(binding))
      .map(entry => `${entry.scopeId}.${entry.actionId}`);
    expect(claimants('N')).toEqual(['review-editor.nextChange']);
    expect(claimants('Shift+N')).toEqual(['review-editor.prevChange']);
    expect(claimants('P')).toEqual(['review-markdown-preview.cycleMarkdownView']);
  });

  // Guided review chapters step on J / K, shared only with the file tree's next / previous file: App draws the file
  // tree only while the guide is closed and the guide only while it is open, so the two never listen at once. A third
  // claimant would double-fire (no cross-scope arbitration).
  it('binds next / previous chapter to J and K, shared only with the file tree', () => {
    expect(getShortcut(reviewSettingsShortcutRegistry, 'review-guide', 'nextChapter')?.bindings).toEqual(['J']);
    expect(getShortcut(reviewSettingsShortcutRegistry, 'review-guide', 'prevChapter')?.bindings).toEqual(['K']);
    const claimants = (binding: string) => listRegistryShortcuts(reviewSettingsShortcutRegistry)
      .filter(entry => entry.bindings.includes(binding))
      .map(entry => `${entry.scopeId}.${entry.actionId}`)
      .sort();
    expect(claimants('J')).toEqual(['review-file-tree.nextFile', 'review-guide.nextChapter']);
    expect(claimants('K')).toEqual(['review-file-tree.prevFile', 'review-guide.prevChapter']);
  });

  // The two HTML-surface chords are the only way back into annotate mode after
  // Esc and the only keyboard way to the header eye, so they have to reach both
  // plan registries (the marketing docs page and the help modal read them from
  // there) and each has to stay a single claimant: the dispatcher has no
  // cross-scope arbitration, so a second claimant would double-fire and the
  // toggle would land back where it started.
  it('binds the HTML annotate and tools chords once on every plan surface', () => {
    const expected = {
      toggleAnnotateMode: 'Mod+Shift+A',
      toggleTools: 'Mod+Shift+X',
    };

    for (const registry of [planReviewSettingsShortcutRegistry, annotateSettingsShortcutRegistry]) {
      for (const [actionId, binding] of Object.entries(expected)) {
        expect(getShortcut(registry, 'html-annotate', actionId)?.bindings).toEqual([binding]);

        const claimants = listRegistryShortcuts(registry)
          .filter(entry => entry.bindings.includes(binding))
          .map(entry => `${entry.scopeId}.${entry.actionId}`);
        expect(claimants).toEqual([`html-annotate.${actionId}`]);
      }
    }
  });

  // The mode switcher renders on both plan surfaces, so the scope has to reach
  // both registries — and each digit has to stay a single claimant, since the
  // dispatcher has no cross-scope arbitration.
  it('binds annotation mode once on every plan surface', () => {
    const expected = {
      selectMarkupMode: ['Shift+1'],
      selectCommentMode: ['Shift+2'],
      selectRedlineMode: ['Shift+3'],
      selectQuickLabelMode: ['Shift+4'],
    };

    for (const registry of [planReviewSettingsShortcutRegistry, annotateSettingsShortcutRegistry]) {
      for (const [actionId, bindings] of Object.entries(expected)) {
        expect(getShortcut(registry, 'annotation-mode', actionId)?.bindings).toEqual(bindings);

        const claimants = listRegistryShortcuts(registry)
          .filter(entry => entry.bindings.includes(bindings[0]))
          .map(entry => `${entry.scopeId}.${entry.actionId}`);
        expect(claimants).toEqual([`annotation-mode.${actionId}`]);
      }
    }
  });

  // The quick-label picker claims bare digits. Holding Shift has to steer the
  // keystroke to the mode switcher instead of firing both.
  it('does not fire the bare-digit label picker while Shift is held', () => {
    const shiftedDigit = {
      key: '!', code: 'Digit1', ctrlKey: false, metaKey: false, shiftKey: true, altKey: false,
    } as KeyboardEvent;

    expect(matchesShortcutBinding(shiftedDigit, '1-0')).toBe(false);
    expect(matchesShortcutBinding(shiftedDigit, 'Shift+1')).toBe(true);
  });

  it('matches normalized runtime bindings', () => {
    const submitEvent = { key: 'Enter', ctrlKey: true, metaKey: false, shiftKey: false, altKey: false, code: 'Enter' } as KeyboardEvent;
    const reverseSearchEvent = { key: 'F3', ctrlKey: false, metaKey: false, shiftKey: true, altKey: false, code: 'F3' } as KeyboardEvent;
    const typeEvent = { key: 'A', ctrlKey: false, metaKey: false, shiftKey: true, altKey: false, code: 'KeyA' } as KeyboardEvent;
    const quickLabelEvent = { key: '3', ctrlKey: false, metaKey: false, shiftKey: false, altKey: true, code: 'Digit3' } as KeyboardEvent;
    const macOptionQuickLabelEvent = { key: '£', ctrlKey: false, metaKey: false, shiftKey: false, altKey: true, code: 'Digit3' } as KeyboardEvent;
    const wrongEvent = { key: 'Enter', ctrlKey: false, metaKey: false, shiftKey: false, altKey: true, code: 'Enter' } as KeyboardEvent;
    const spaceEvent = {
      key: ' ',
      ctrlKey: false,
      metaKey: false,
      shiftKey: false,
      altKey: false,
      code: 'Space',
    };
    const questionEvent = {
      key: '?',
      ctrlKey: false,
      metaKey: false,
      shiftKey: true,
      altKey: false,
      code: 'Slash',
    };

    expect(matchesShortcutBinding(submitEvent, 'Mod+Enter')).toBe(true);
    expect(matchesShortcutBinding(reverseSearchEvent, 'Shift+F3')).toBe(true);
    expect(matchesShortcutBinding(typeEvent, 'A-Z')).toBe(true);
    expect(matchesShortcutBinding(quickLabelEvent, 'Alt+1-0')).toBe(true);
    expect(matchesShortcutBinding(macOptionQuickLabelEvent, 'Alt+1-0')).toBe(true);
    expect(matchesShortcutBinding(spaceEvent, 'Space')).toBe(true);
    expect(matchesShortcutBinding(questionEvent, '?')).toBe(true);
    expect(matchesShortcutBinding(wrongEvent, 'Mod+Enter')).toBe(false);
  });

  it('fires no shortcut on a key an input method holds, in either shape, and fires on the plain key', () => {
    const scope = defineShortcutScope({ id: 'ime', title: 'IME', shortcuts: { close: { description: 'Close', bindings: ['Escape'], section: 'S' }, send: { description: 'Send', bindings: ['Mod+Enter'], section: 'S' } } });
    const cases: Array<[string, Partial<KeyboardEvent>, boolean]> = [
      ['Escape', { isComposing: true }, false],
      ['Escape', { keyCode: 229 }, false],
      ['Escape', { keyCode: 27 }, true],
      ['Enter', { isComposing: true }, false],
      ['Enter', { keyCode: 229 }, false],
      ['Enter', { keyCode: 13 }, true],
    ];
    for (const [key, shape, fires] of cases) {
      const calls: string[] = [];
      const event = { key, code: key, ctrlKey: key === 'Enter', metaKey: false, shiftKey: false, altKey: false, isComposing: false, keyCode: 0, ...shape, preventDefault: () => {} } as unknown as KeyboardEvent;
      expect({ key, shape, fired: dispatchShortcutEvent(scope, { close: () => calls.push('close'), send: () => calls.push('send') }, event) }).toEqual({ key, shape, fired: fires });
      expect(calls.length).toBe(fires ? 1 : 0);
    }
  });

  it('matches a letter by its physical key only in a scope that opts in (lettersByCode)', () => {
    // Russian layout: the E key types у. Off by default, so plan review and code review match as before.
    const cyrillicE = { key: 'у', code: 'KeyE', ctrlKey: false, metaKey: false, shiftKey: false, altKey: false } as KeyboardEvent;
    const plain = defineShortcutScope({ id: 'plain', title: 'Plain', shortcuts: { act: { description: 'Act', bindings: ['E'], section: 'S' } } });
    const optedIn = defineShortcutScope({ id: 'opted', title: 'Opted', lettersByCode: true, shortcuts: { act: { description: 'Act', bindings: ['E'], section: 'S' } } });
    const calls: string[] = [];
    expect(dispatchShortcutEvent(plain, { act: () => calls.push('plain') }, cyrillicE)).toBe(false);
    expect(dispatchShortcutEvent(optedIn, { act: () => calls.push('opted') }, cyrillicE)).toBe(true);
    expect(calls).toEqual(['opted']);
    // A Latin character on another key is that character, opted in or not (AZERTY's A on KeyQ is never Q).
    const azertyA = { ...cyrillicE, key: 'a', code: 'KeyQ' } as KeyboardEvent;
    expect(matchesShortcutBinding(azertyA, 'Q', { lettersByCode: true })).toBe(false);
    expect(matchesShortcutBinding(azertyA, 'A', { lettersByCode: true })).toBe(true);
  });

  it('lettersByCode never turns punctuation, a dead key or an unidentified key into a letter', () => {
    const on = { lettersByCode: true };
    const key = (k: string, code: string, shiftKey = false) => ({ key: k, code, ctrlKey: false, metaKey: false, shiftKey, altKey: false }) as KeyboardEvent;
    // US Dvorak: `.` on KeyE, `>` (Shift) on KeyE, `;` on KeyZ, `'` on KeyQ.
    expect(matchesShortcutBinding(key('.', 'KeyE'), 'E', on)).toBe(false);
    expect(matchesShortcutBinding(key('>', 'KeyE', true), 'Shift+E', on)).toBe(false);
    expect(matchesShortcutBinding(key(';', 'KeyZ'), 'Z', on)).toBe(false);
    expect(matchesShortcutBinding(key("'", 'KeyQ'), 'Q', on)).toBe(false);
    // Hebrew: `/` on KeyQ stays `/` only.
    expect(matchesShortcutBinding(key('/', 'KeyQ'), 'Q', on)).toBe(false);
    expect(matchesShortcutBinding(key('/', 'KeyQ'), '/', on)).toBe(true);
    // AZERTY `,` on KeyM; Colemak `;` on KeyP.
    expect(matchesShortcutBinding(key(',', 'KeyM'), 'M', on)).toBe(false);
    expect(matchesShortcutBinding(key(';', 'KeyP'), 'P', on)).toBe(false);
    // Dead and unidentified keys.
    expect(matchesShortcutBinding(key('Dead', 'KeyE'), 'E', on)).toBe(false);
    expect(matchesShortcutBinding(key('Unidentified', 'KeyE'), 'E', on)).toBe(false);
    // A non-Latin letter still falls back (Hebrew ק on KeyE), and Dvorak's real letters match by character.
    expect(matchesShortcutBinding(key('ק', 'KeyE'), 'E', on)).toBe(true);
    expect(matchesShortcutBinding(key('e', 'KeyD'), 'E', on)).toBe(true);
    expect(matchesShortcutBinding(key('e', 'KeyD'), 'D', on)).toBe(false);
  });

  it('dispatches matching registry actions', () => {
    const calls: string[] = [];
    const event = { key: 'Enter', ctrlKey: true, metaKey: false, shiftKey: false, altKey: false } as KeyboardEvent;

    const handled = dispatchShortcutEvent(planReviewSettingsShortcutRegistry[0], {
      submitPlan: () => calls.push('submitPlan'),
      quickSave: () => calls.push('quickSave'),
    }, event);

    expect(handled).toBe(true);
    expect(calls).toEqual(['submitPlan']);
  });

  it('can dispatch annotate submit after plan submit declines the same binding', () => {
    const calls: string[] = [];
    const event = {
      key: 'Enter',
      ctrlKey: true,
      metaKey: false,
      shiftKey: false,
      altKey: false,
      preventDefault: () => calls.push('preventDefault'),
    } as unknown as KeyboardEvent;

    const handled = dispatchShortcutEvent(planEditorShortcuts, {
      submitPlan: {
        when: () => false,
        handle: () => calls.push('submitPlan'),
      },
      submitAnnotations: {
        when: () => true,
        handle: () => {
          event.preventDefault();
          calls.push('submitAnnotations');
        },
      },
    }, event);

    expect(handled).toBe(true);
    expect(calls).toEqual(['preventDefault', 'submitAnnotations']);
  });

  it('supports guarded handlers and continues after a failed guard', () => {
    const guardedScope = defineShortcutScope({
      id: 'guarded',
      title: 'Guarded',
      shortcuts: {
        primary: {
          description: 'Primary',
          bindings: ['Enter'],
          section: 'Actions',
          preventDefault: true,
        },
        fallback: {
          description: 'Fallback',
          bindings: ['Enter'],
          section: 'Actions',
          preventDefault: true,
        },
      },
    });

    const calls: string[] = [];
    const event = {
      key: 'Enter',
      ctrlKey: false,
      metaKey: false,
      shiftKey: false,
      altKey: false,
      preventDefault: () => calls.push('preventDefault'),
    } as unknown as KeyboardEvent;

    const handled = dispatchShortcutEvent(guardedScope, {
      primary: {
        when: () => false,
        handle: () => calls.push('primary'),
      },
      fallback: {
        when: () => true,
        handle: () => calls.push('fallback'),
      },
    }, event);

    expect(handled).toBe(true);
    expect(calls).toEqual(['preventDefault', 'fallback']);
  });

  it('parses double-tap bindings', () => {
    expect(parseDoubleTapBinding('Alt Alt')).toBe('Alt');
    expect(parseDoubleTapBinding('Shift Shift')).toBe('Shift');
    expect(parseDoubleTapBinding('Alt hold')).toBeNull();
    expect(parseDoubleTapBinding('Mod+Enter')).toBeNull();
    expect(parseDoubleTapBinding('Alt Shift')).toBeNull(); // different keys
    expect(parseDoubleTapBinding('Alt+Shift Alt+Shift')).toBeNull(); // multi-key groups
  });

  it('matches key names for sequential binding support', () => {
    const altEvent = { key: 'Alt' } as KeyboardEvent;
    const shiftEvent = { key: 'Shift' } as KeyboardEvent;
    const metaEvent = { key: 'Meta' } as KeyboardEvent;
    const ctrlEvent = { key: 'Control' } as KeyboardEvent;

    expect(matchesKeyName(altEvent, 'Alt')).toBe(true);
    expect(matchesKeyName(altEvent, 'Shift')).toBe(false);
    expect(matchesKeyName(shiftEvent, 'Shift')).toBe(true);
    expect(matchesKeyName(metaEvent, 'Mod')).toBe(true);
    expect(matchesKeyName(ctrlEvent, 'Mod')).toBe(true);
  });

  it('does not handle or prevent default when a guard fails', () => {
    const guardedScope = defineShortcutScope({
      id: 'guarded-skip',
      title: 'Guarded Skip',
      shortcuts: {
        save: {
          description: 'Save',
          bindings: ['Mod+S'],
          section: 'Actions',
          preventDefault: true,
        },
      },
    });

    let preventDefaultCalls = 0;
    const event = {
      key: 's',
      ctrlKey: true,
      metaKey: false,
      shiftKey: false,
      altKey: false,
      preventDefault: () => {
        preventDefaultCalls += 1;
      },
    } as unknown as KeyboardEvent;

    const handled = dispatchShortcutEvent(guardedScope, {
      save: {
        when: () => false,
        handle: () => {
          throw new Error('should not run');
        },
      },
    }, event);

    expect(handled).toBe(false);
    expect(preventDefaultCalls).toBe(0);
  });

  it('assigns review history, copy, and collapse chords to their real registry owners', () => {
    const claimants = (binding: string) => listRegistryShortcuts(reviewSettingsShortcutRegistry)
      .filter((entry) => entry.bindings.includes(binding))
      .map((entry) => `${entry.scopeId}.${entry.actionId}`);

    expect(claimants('Mod+Z')).toEqual(['history.undo']);
    expect(claimants('Mod+Shift+Z')).toEqual(['history.redo']);
    expect(claimants('Mod+Y')).toEqual(['history.redo']);
    expect(claimants('Z')).toEqual(['review-all-files-diff.undoCollapse']);
    expect(claimants('Mod+Shift+Y')).toEqual(['review-editor.copyFeedback']);
  });

  it('switches annotation mode on Shift+1-4 across keyboard layouts', () => {
    const calls: string[] = [];
    const handlers = {
      selectMarkupMode: () => calls.push('selection'),
      selectCommentMode: () => calls.push('comment'),
      selectRedlineMode: () => calls.push('redline'),
      selectQuickLabelMode: () => calls.push('quickLabel'),
    };

    let preventDefaultCalls = 0;
    const preventDefault = () => {
      preventDefaultCalls += 1;
    };

    // Shift+2 reports '@' on a US layout, so matching has to fall back to event.code.
    const shiftedDigit = {
      key: '@', code: 'Digit2', ctrlKey: false, metaKey: false, shiftKey: true, altKey: false, preventDefault,
    } as unknown as KeyboardEvent;
    expect(dispatchShortcutEvent(annotationModeShortcuts, handlers, shiftedDigit)).toBe(true);

    const plainDigit = {
      key: '3', code: 'Digit3', ctrlKey: false, metaKey: false, shiftKey: true, altKey: false, preventDefault,
    } as unknown as KeyboardEvent;
    expect(dispatchShortcutEvent(annotationModeShortcuts, handlers, plainDigit)).toBe(true);

    expect(calls).toEqual(['comment', 'redline']);
    expect(preventDefaultCalls).toBe(2);
  });

  // PR2/PR3 registered the decision-control scope in both adopting settings
  // registries (the entries feed the help modal and the generated marketing
  // shortcuts page — bindings must match shipped behavior). Guards the live
  // registrations: a duplicate scope id or non-normalized binding token would
  // only surface as a throw at app startup otherwise.
  it('decision-control scope is registered for annotate and review', () => {
    expect(decisionControlShortcuts.id).toBe('decision-control');
    expect([...annotateSettingsShortcutRegistry].some((scope) => scope.id === 'decision-control')).toBe(true);
    expect([...reviewSettingsShortcutRegistry].some((scope) => scope.id === 'decision-control')).toBe(true);
    expect(validateShortcutRegistry([...annotateSettingsShortcutRegistry])).toEqual([]);
    expect(validateShortcutRegistry([...reviewSettingsShortcutRegistry])).toEqual([]);
  });

  it('leaves annotation mode alone when Alt is held', () => {
    // AltGr sends Ctrl+Alt; the binding declares no Alt, so it must not fire.
    const altGrEvent = {
      key: '1', code: 'Digit1', ctrlKey: false, metaKey: false, shiftKey: true, altKey: true,
      preventDefault: () => {
        throw new Error('should not run');
      },
    } as unknown as KeyboardEvent;

    const handled = dispatchShortcutEvent(annotationModeShortcuts, {
      selectMarkupMode: () => {
        throw new Error('should not run');
      },
    }, altGrEvent);

    expect(handled).toBe(false);
  });

  // Rich-text copy is the toolbar's Copy button only (owner's decision on #2191):
  // Cmd+Option+C is Chrome's Inspect Element key on a Mac, and new shortcuts
  // need the owner's approval. No surface may bind Alt+C, and Mod+C stays the
  // one copy binding, described as before.
  it('registers no keyboard shortcut for rich-text copy', () => {
    const registries = [
      planReviewSettingsShortcutRegistry,
      annotateSettingsShortcutRegistry,
      reviewSettingsShortcutRegistry,
    ];
    const altC = { key: 'c', code: 'KeyC', ctrlKey: true, metaKey: false, shiftKey: false, altKey: true } as KeyboardEvent;
    const macAltC = { key: 'ç', code: 'KeyC', ctrlKey: false, metaKey: true, shiftKey: false, altKey: true } as KeyboardEvent;
    for (const registry of registries) {
      for (const entry of listRegistryShortcuts(registry)) {
        expect(entry.description.toLowerCase()).not.toContain('rich');
        for (const binding of entry.bindings) {
          expect(matchesShortcutBinding(altC, binding)).toBe(false);
          expect(matchesShortcutBinding(macAltC, binding)).toBe(false);
        }
      }
    }
  });
});
