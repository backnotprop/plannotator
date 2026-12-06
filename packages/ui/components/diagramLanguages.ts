const GRAPHVIZ_LANGUAGES = new Set(['dot', 'graphviz', 'gv']);

function getFenceLanguage(language?: string): string | undefined {
  return language?.trim().split(/\s+/, 1)[0]?.toLowerCase();
}

export function isNativeDiagramLanguage(language?: string): boolean {
  return getFenceLanguage(language) === 'plannotator-diagram';
}

export function isMermaidLanguage(language?: string): boolean {
  return getFenceLanguage(language) === 'mermaid';
}

/** A whole `.excalidraw` file a host handed in as one block (never a fence: the Viewer draws it only with `diagramSourceLineOffset` 0). */
export function isExcalidrawLanguage(language?: string): boolean {
  return getFenceLanguage(language) === 'excalidraw';
}

export function isGraphvizLanguage(language?: string): boolean {
  const normalizedLanguage = getFenceLanguage(language);
  return normalizedLanguage ? GRAPHVIZ_LANGUAGES.has(normalizedLanguage) : false;
}
