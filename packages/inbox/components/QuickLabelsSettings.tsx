/**
 * Settings → Quick labels (`#settings/labels`): edit the shared quick labels stored in
 * ~/.plannotator/config.json (`quickLabels`, shared with Plan Review and Annotate).
 */
import { useEffect, useState } from 'react';
import {
  DEFAULT_INBOX_QUICK_LABELS,
  INBOX_QUICK_LABEL_COLORS,
  INBOX_QUICK_LABELS_MAX,
  quickLabelIdFromText,
  type InboxQuickLabel,
} from '@plannotator/core/inbox-types';
import {
  LABEL_COLOR_MAP,
  emojiFromFieldInput,
  moveQuickLabel,
  quickLabelShortcutDigit,
  resetQuickLabels as resetUiQuickLabels,
  saveQuickLabels as saveUiQuickLabels,
} from '@plannotator/ui/utils/quickLabels';
import { altKey, isMac } from '@plannotator/ui/utils/platform';
import { saveInboxQuickLabels } from '../data/quickLabels';
import { Icon } from '../icons';

interface QuickLabelRow {
  key: string;
  label: InboxQuickLabel;
}

let rowSeq = 0;
const nextRowKey = () => `ib-ql-${++rowSeq}`;
const toRows = (labels: readonly InboxQuickLabel[]): QuickLabelRow[] =>
  labels.map((label) => ({ key: nextRowKey(), label: { ...label } }));

const shortcutHint = (index: number): string | null => {
  const digit = quickLabelShortcutDigit(index);
  return digit ? `${altKey}${isMac ? '' : '+'}${digit}` : null;
};

export interface QuickLabelsSettingsProps {
  initial: InboxQuickLabel[] | null;
  onSaved?: (labels: InboxQuickLabel[] | null) => void;
}

export function QuickLabelsSettings({ initial, onSaved }: QuickLabelsSettingsProps) {
  const [rows, setRows] = useState<QuickLabelRow[]>(() => toRows(initial ?? DEFAULT_INBOX_QUICK_LABELS));
  const [editingTipKey, setEditingTipKey] = useState<string | null>(null);
  const [emojiDrafts, setEmojiDrafts] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [savedNotice, setSavedNotice] = useState(false);

  useEffect(() => {
    setRows(toRows(initial ?? DEFAULT_INBOX_QUICK_LABELS));
    setEmojiDrafts({});
    setEditingTipKey(null);
  }, [initial]);

  const persist = async (next: InboxQuickLabel[] | null) => {
    setBusy(true);
    setError(null);
    setSavedNotice(false);
    try {
      const answer = await saveInboxQuickLabels(next);
      if (answer.quick_labels === null) resetUiQuickLabels();
      else saveUiQuickLabels(answer.quick_labels);
      onSaved?.(answer.quick_labels);
      setSavedNotice(true);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Quick labels could not be saved.');
    } finally {
      setBusy(false);
    }
  };

  const commit = (next: QuickLabelRow[]) => {
    setRows(next);
    const cleaned = next.map((row) => ({
      ...row.label,
      id: quickLabelIdFromText(row.label.text),
      text: row.label.text.trim(),
      ...(row.label.tip?.trim() ? { tip: row.label.tip.trim() } : { tip: undefined }),
    }));
    if (cleaned.every((label) => label.text.length > 0)) {
      void persist(cleaned);
    }
  };

  const updateRow = (key: string, patch: Partial<InboxQuickLabel>) => {
    commit(rows.map((row) => (row.key === key ? { ...row, label: { ...row.label, ...patch } } : row)));
  };

  const move = (index: number, delta: -1 | 1) => {
    const to = index + delta;
    if (to < 0 || to >= rows.length) return;
    commit(moveQuickLabel(rows, index, to));
  };

  const remove = (key: string) => {
    const next = rows.filter((row) => row.key !== key);
    if (editingTipKey === key) setEditingTipKey(null);
    setEmojiDrafts((drafts) => {
      if (!(key in drafts)) return drafts;
      const { [key]: _dropped, ...rest } = drafts;
      return rest;
    });
    commit(next);
  };

  const add = () => {
    if (rows.length >= INBOX_QUICK_LABELS_MAX) return;
    const color = INBOX_QUICK_LABEL_COLORS[rows.length % INBOX_QUICK_LABEL_COLORS.length]!;
    const created: QuickLabelRow = {
      key: nextRowKey(),
      label: { id: 'new-label', emoji: '💬', text: 'New label', color },
    };
    commit([...rows, created]);
  };

  const reset = () => {
    setRows(toRows(DEFAULT_INBOX_QUICK_LABELS));
    setEmojiDrafts({});
    setEditingTipKey(null);
    void persist(null);
  };

  return (
    <section className="ib-sgroup" aria-labelledby="ib-g-quick-labels">
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
        <div>
          <h2 id="ib-g-quick-labels">Quick labels</h2>
          <p>
            Preset one-click labels stored in <code>config.json</code>. The first ten map to {altKey}
            {isMac ? '' : '+'}1–9 and 0.
          </p>
        </div>
        <button type="button" className="ib-btn" disabled={busy} onClick={reset}>
          Reset to defaults
        </button>
      </div>

      {error && (
        <div className="ib-card" role="alert" style={{ color: 'var(--destructive)', marginBottom: 10 }}>
          {error}
        </div>
      )}

      <div className="ib-card" style={{ display: 'flex', flexDirection: 'column', gap: 8, padding: 12 }}>
        {rows.map((row, index) => {
          const { key, label } = row;
          const hint = shortcutHint(index);
          const emojiDraft = emojiDrafts[key];
          const emojiInvalid = emojiDraft !== undefined;
          const tipOpen = editingTipKey === key;
          const colorStyle = LABEL_COLOR_MAP[label.color] ?? LABEL_COLOR_MAP.blue!;
          return (
            <div
              key={key}
              data-inbox-quick-label-row={key}
              style={{
                display: 'flex',
                flexDirection: 'column',
                gap: 6,
                paddingBottom: index < rows.length - 1 ? 8 : 0,
                borderBottom: index < rows.length - 1 ? '1px solid var(--border)' : undefined,
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <span
                  style={{
                    minWidth: 32,
                    fontSize: 11,
                    fontFamily: 'var(--font-mono, ui-monospace, monospace)',
                    color: 'var(--muted-foreground)',
                  }}
                >
                  {hint ?? '—'}
                </span>
                <input
                  type="text"
                  aria-label={`Emoji for ${label.text || 'label'}`}
                  value={emojiDraft ?? label.emoji}
                  onChange={(e) => {
                    const parsed = emojiFromFieldInput(e.target.value, label.emoji);
                    if (parsed) {
                      setEmojiDrafts((d) => {
                        if (!(key in d)) return d;
                        const { [key]: _dropped, ...rest } = d;
                        return rest;
                      });
                      if (parsed !== label.emoji) updateRow(key, { emoji: parsed });
                    } else {
                      setEmojiDrafts((d) => ({ ...d, [key]: e.target.value }));
                    }
                  }}
                  onBlur={() => {
                    setEmojiDrafts((d) => {
                      if (!(key in d)) return d;
                      const { [key]: _dropped, ...rest } = d;
                      return rest;
                    });
                  }}
                  style={{
                    width: 40,
                    textAlign: 'center',
                    padding: '4px 6px',
                    borderRadius: 8,
                    border: `1px solid ${emojiInvalid ? 'var(--destructive)' : 'var(--border)'}`,
                    background: colorStyle.bg,
                  }}
                />
                <input
                  type="text"
                  aria-label="Label text"
                  value={label.text}
                  onChange={(e) => {
                    const value = e.target.value;
                    setRows((prev) => prev.map((r) => (r.key === key ? { ...r, label: { ...r.label, text: value } } : r)));
                  }}
                  onBlur={() => {
                    if (label.text.trim()) commit(rows);
                  }}
                  placeholder="Short label"
                  style={{
                    flex: '1 1 160px',
                    minWidth: 120,
                    padding: '4px 8px',
                    borderRadius: 8,
                    border: '1px solid var(--border)',
                    background: 'var(--background)',
                    color: 'var(--foreground)',
                  }}
                />
                <select
                  aria-label={`Color for ${label.text || 'label'}`}
                  value={label.color}
                  onChange={(e) => updateRow(key, { color: e.target.value })}
                  style={{
                    padding: '4px 6px',
                    borderRadius: 8,
                    border: '1px solid var(--border)',
                    background: 'var(--background)',
                    color: 'var(--foreground)',
                  }}
                >
                  {INBOX_QUICK_LABEL_COLORS.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  className="ib-btn"
                  aria-expanded={tipOpen}
                  onClick={() => setEditingTipKey(tipOpen ? null : key)}
                >
                  {label.tip ? 'Tip ✓' : 'Tip'}
                </button>
                <button
                  type="button"
                  className="ib-btn"
                  aria-label={`Move ${label.text || 'label'} up`}
                  disabled={index === 0 || busy}
                  onClick={() => move(index, -1)}
                >
                  <Icon name="chevU" size={14} />
                </button>
                <button
                  type="button"
                  className="ib-btn"
                  aria-label={`Move ${label.text || 'label'} down`}
                  disabled={index === rows.length - 1 || busy}
                  onClick={() => move(index, 1)}
                >
                  <Icon name="chevD" size={14} />
                </button>
                <button
                  type="button"
                  className="ib-btn"
                  aria-label={`Remove ${label.text || 'label'}`}
                  disabled={busy}
                  onClick={() => remove(key)}
                >
                  <Icon name="x" size={14} />
                </button>
              </div>
              {tipOpen && (
                <textarea
                  rows={2}
                  aria-label={`Tip for ${label.text || 'label'}`}
                  value={label.tip ?? ''}
                  placeholder="Optional instruction sent to the agent when this label is picked"
                  onChange={(e) => {
                    const tip = e.target.value;
                    setRows((prev) => prev.map((r) => (r.key === key ? { ...r, label: { ...r.label, tip } } : r)));
                  }}
                  onBlur={() => commit(rows)}
                  style={{
                    width: '100%',
                    padding: '6px 8px',
                    borderRadius: 8,
                    border: '1px solid var(--border)',
                    background: 'var(--background)',
                    color: 'var(--foreground)',
                    resize: 'vertical',
                  }}
                />
              )}
            </div>
          );
        })}

        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', paddingTop: 4 }}>
          <button type="button" className="ib-btn" disabled={busy || rows.length >= INBOX_QUICK_LABELS_MAX} onClick={add}>
            Add label
          </button>
          {savedNotice && (
            <span style={{ fontSize: 12, color: 'var(--muted-foreground)' }} role="status">
              Saved to config.json
            </span>
          )}
        </div>
      </div>
    </section>
  );
}
