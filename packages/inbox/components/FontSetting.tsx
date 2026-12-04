/**
 * Settings → General → Appearance → Font (inboxFont.ts): plan review's
 * Document font picker (@plannotator/ui `FontFamilyField`, its choices and its
 * Custom… field) drawn with the Inbox's own controls, the ones Settings →
 * Reviews' Code Font uses. Styles: inboxFont.css.
 */
import { FontFamilyField } from '@plannotator/ui/components/settings/FontFamilyField';
import { DOCUMENT_FONT_OPTIONS, documentFontStack } from '@plannotator/ui/utils/documentFont';
import { INBOX_REVIEW_SETTINGS_CONTROLS, InboxReviewPhone } from '../reviewSettings/InboxReviewControls';
import { chooseFont, useInboxFont } from '../inboxFont';
import { usePhone } from '../phone';

export function FontSetting() {
  const font = useInboxFont();
  const phone = usePhone();
  return (
    <div className="ib-prow ib-font-row" data-settings-font={font}>
      <span className="ib-txt">
        <span className="ib-l" id="ib-font-label">
          Font
        </span>
        <span className="ib-desc">Applies to the whole Inbox; code keeps its own font.</span>
      </span>
      <span className="ib-ctl ib-rs ib-font-ctl">
        <InboxReviewPhone.Provider value={phone}>
          <FontFamilyField
            showLabel={false}
            controls={INBOX_REVIEW_SETTINGS_CONTROLS}
            label="Font"
            value={font}
            onSave={(next) => void chooseFont(next)}
            options={DOCUMENT_FONT_OPTIONS}
            previewStack={documentFontStack}
            previewText="Preview: The quick brown fox jumps over the lazy dog."
            customAriaLabel="Custom font name"
            customPlaceholder="Font name as installed, e.g. Iowan Old Style"
            notFoundText="Not found — the Inbox keeps the theme font"
            previewClassName="ib-font-preview"
          />
        </InboxReviewPhone.Provider>
      </span>
    </div>
  );
}
