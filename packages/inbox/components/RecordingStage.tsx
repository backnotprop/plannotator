import type { ComponentProps, ReactNode, RefObject } from 'react';
import { formatInboxVideoTime, inboxAttachmentKindLabel, readInboxVideoTime, type InboxAttachmentState } from '@plannotator/core/inbox-types';
import { togglePlay } from '@plannotator/ui/components/video-timeline';
import type { Annotation } from '@plannotator/ui/types';
import { plural } from '../format';
import { Icon } from '../icons';
import { AudioScrub, useAudioPeaks } from './AudioPlayer';
import { FileName } from './FileName';
import { Tip } from './Tip';

/**
 * A recording's player card: play / pause, the waveform to scrub, the time and speed, and a rail with one dot per
 * comment at its moment (a click opens it), the comment being written, the playhead.
 */
export function RecordingStage({ attachment, mediaRef, media, meta, current, span, playing, pinned, comments, selectedId, phone, speed, onScrub, onFocusChange, onOpen }: {
  attachment: InboxAttachmentState;
  mediaRef: RefObject<HTMLAudioElement | null>;
  media: ComponentProps<'audio'>;
  meta: string;
  current: number;
  span: number | null;
  playing: boolean;
  pinned: number | null;
  comments: readonly Annotation[];
  selectedId: string | null;
  phone: boolean | undefined;
  speed: ReactNode;
  onScrub: (time: number) => void;
  onFocusChange: (focused: boolean) => void;
  onOpen: (annotation: Annotation) => void;
}) {
  // Its peaks once decoded (a small file), else the plain bar.
  const peaks = useAudioPeaks(media.src ?? '', attachment.current?.size ?? attachment.size);
  const at = (time: number) => `${Math.min(100, Math.max(0, (time / span!) * 100))}%`;
  return (
    <div className="ib-audbox" data-audio-player="">
      <audio ref={mediaRef} {...media} />
      {/* Its name (a phone in full screen shows no header), and its type and length (a phone's length is in the line under the bar). */}
      <div className="ib-audtop">
        <span className="ib-audic" aria-hidden="true">
          <Icon name="music" size={16} />
        </span>
        <span className="ib-audnm">
          <FileName name={attachment.name} />
        </span>
        <span className="ib-audmeta">{[inboxAttachmentKindLabel(attachment.kind, attachment.name, attachment.media_type), phone ? '' : meta].filter(Boolean).join(' · ')}</span>
      </div>
      <div className="ib-audrow">
        <button type="button" className="ib-audplay" onClick={() => mediaRef.current && togglePlay(mediaRef.current)} aria-label={playing ? 'Pause' : 'Play'} data-audio-play={playing ? 'playing' : 'paused'}>
          <Icon name={playing ? 'pause' : 'play'} size={18} />
        </button>
        <div className="ib-audtrack">
          <AudioScrub name={attachment.name} peaks={peaks} current={current} span={span} onSeek={onScrub} onFocusChange={onFocusChange}>
            {span !== null && <span className="ib-vplay" style={{ left: at(current) }} aria-hidden="true" />}
          </AudioScrub>
          <div className="ib-vrail" role="group" aria-label="Comments on the timeline" data-video-rail="">
            {span !== null &&
              comments.map((annotation) => {
                const time = readInboxVideoTime(annotation)!;
                return (
                  <Tip key={annotation.id} content={`${formatInboxVideoTime(time)}: ${annotation.text ?? ''}`}>
                    <button
                      type="button"
                      className={`ib-vdot${annotation.id === selectedId ? ' ib-on' : ''}`}
                      style={{ left: at(time) }}
                      onClick={() => onOpen(annotation)}
                      aria-label={`Go to the comment at ${formatInboxVideoTime(time)}`}
                      data-video-dot={annotation.id}
                    />
                  </Tip>
                );
              })}
            {span !== null && pinned !== null && <span className="ib-vdot ib-draft" style={{ left: at(pinned) }} aria-hidden="true" data-video-draft-dot="" />}
          </div>
        </div>
        <span className="ib-audtime" data-video-time-now="">
          {formatInboxVideoTime(current)}
          {span !== null && <span className="ib-mut"> / {formatInboxVideoTime(span)}</span>}
        </span>
        {speed}
      </div>
      {phone && (
        <div className="ib-vmeta" data-video-meta="">
          <span>{meta}</span>
          <span className="ib-sp" />
          <span>{plural(comments.length, 'comment')}</span>
        </div>
      )}
    </div>
  );
}
