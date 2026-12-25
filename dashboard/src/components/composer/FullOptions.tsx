import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { formatDuration, parseTimecode, type MediaInfo } from '../../api';
import { useMode } from '../../design/mode';
import { EASE_OUT } from '../motionKit';
import { Chip, Segmented, Switch } from '../ui';
import { ClipTimeline } from './ClipTimeline';
import { AUDIO_CHOICES, PICKS_ITEMS, TAB_LABELS, hasManyItems, toTimecode, type Choices, type Rung, type Tab } from './model';
import { ItemPicker, OptionRow, SubtitleChips, SwitchLabel } from './parts';
import { QualityLadder } from './QualityLadder';

/**
 * Every choice for one link, one tab at a time. Simple mode reaches it through "Diğer…" and sees
 * only what changes the result visibly; codec, container, sound processing and sponsor handling
 * need developer options (their defaults keep applying either way).
 */
export function FullOptions({
  info,
  tabs,
  tab,
  onTab,
  choices: c,
  set,
  rungs,
}: {
  info: MediaInfo;
  tabs: Tab[];
  tab: Tab;
  onTab: (t: Tab) => void;
  choices: Choices;
  set: (patch: Partial<Choices>) => void;
  rungs: Rung[];
}) {
  const reduce = useReducedMotion();
  const { developer } = useMode();

  const chapterSplit = (text: string) =>
    info.chapters.length > 0 ? (
      <OptionRow label="Bölümler">
        <SwitchLabel text={text}>
          <Switch checked={c.splitChapters} onChange={(v) => set({ splitChapters: v, chapters: v ? c.chapters : [] })} label={text} />
        </SwitchLabel>
        {c.splitChapters ? (
          <div className="chip-scroll" role="group" aria-label="Yalnızca bu bölümler">
            {info.chapters.map((ch, i) => (
              <Chip
                key={ch.startTime}
                selected={c.chapters.includes(i)}
                onClick={() =>
                  set({ chapters: c.chapters.includes(i) ? c.chapters.filter((x) => x !== i) : [...c.chapters, i].sort((a, b) => a - b) })
                }
              >
                <span className="chip-size">{formatDuration(ch.startTime)}</span>
                <span className="chip-text">{ch.title}</span>
              </Chip>
            ))}
          </div>
        ) : null}
      </OptionRow>
    ) : null;

  const clipStart = parseTimecode(c.clipStart) ?? 0;
  const clipEnd = parseTimecode(c.clipEnd) ?? info.duration ?? 0;
  const clipReadable = info.duration != null && clipEnd > clipStart && clipEnd <= info.duration;

  return (
    <>
      {tabs.length > 1 ? (
        <div className="composer-tabs">
          <Segmented name="composer-tab" value={tab} onChange={onTab} options={tabs.map((t) => ({ value: t, label: TAB_LABELS[t] }))} />
        </div>
      ) : null}

      <AnimatePresence mode="wait" initial={false}>
        <motion.div
          key={tab}
          className="tab-panel"
          initial={reduce ? { opacity: 0 } : { opacity: 0, x: 6 }}
          animate={{ opacity: 1, x: 0 }}
          exit={{ opacity: 0, transition: { duration: 0.08 } }}
          transition={{ duration: 0.2, ease: EASE_OUT }}
        >
          {(tab === 'video' || tab === 'clip') && rungs.length > 0 ? (
            <QualityLadder rungs={rungs} value={c.rung} onChange={(rung) => set({ rung })} showCodec={developer} />
          ) : null}

          {tab === 'clip' ? (
            <>
              {info.duration ? (
                <ClipTimeline
                  duration={info.duration}
                  start={clipReadable ? clipStart : 0}
                  end={clipReadable ? clipEnd : info.duration}
                  chapters={info.chapters}
                  onChange={(s, e) => set({ clipStart: toTimecode(s), clipEnd: toTimecode(e) })}
                />
              ) : null}
              <OptionRow label="Aralık">
                <input
                  className="input mono time-input"
                  placeholder="0:00"
                  value={c.clipStart}
                  onChange={(e) => set({ clipStart: e.target.value })}
                  aria-label="Başlangıç"
                />
                <span className="muted">→</span>
                <input
                  className="input mono time-input"
                  placeholder={formatDuration(info.duration)}
                  value={c.clipEnd}
                  onChange={(e) => set({ clipEnd: e.target.value })}
                  aria-label="Bitiş"
                />
              </OptionRow>
            </>
          ) : null}

          {tab === 'video' ? (
            <>
              {developer ? (
                <>
                  <OptionRow label="Kapsayıcı">
                    <Segmented
                      name="container"
                      size="sm"
                      value={c.container}
                      onChange={(container) => set({ container })}
                      options={[
                        { value: 'mp4', label: 'MP4' },
                        { value: 'mkv', label: 'MKV' },
                        { value: 'webm', label: 'WebM' },
                      ]}
                    />
                  </OptionRow>
                  <OptionRow label="Codec">
                    <Segmented
                      name="codec"
                      size="sm"
                      value={c.codec}
                      onChange={(codec) => set({ codec })}
                      options={[
                        { value: 'compatible', label: 'Uyumlu H.264' },
                        { value: 'best', label: 'En iyi AV1/VP9' },
                      ]}
                    />
                  </OptionRow>
                </>
              ) : null}
              {info.subtitles.length > 0 ? (
                <OptionRow label="Altyazı">
                  <SwitchLabel text="Videoya göm">
                    <Switch checked={c.embedSubs} onChange={(embedSubs) => set({ embedSubs })} label="Altyazıyı videoya göm" />
                  </SwitchLabel>
                  {c.embedSubs ? <SubtitleChips info={info} selected={c.subs} onChange={(subs) => set({ subs })} /> : null}
                </OptionRow>
              ) : null}
              {chapterSplit('Her bölümü ayrı dosya yap')}
            </>
          ) : null}

          {tab === 'audio' ? (
            <>
              <OptionRow label="Biçim">
                {AUDIO_CHOICES.map((a) => (
                  <Chip key={a.key} selected={c.audioKey === a.key} onClick={() => set({ audioKey: a.key })}>
                    {a.label}
                  </Chip>
                ))}
              </OptionRow>
              {developer ? (
                <OptionRow label="Ses işleme">
                  <SwitchLabel text="Ses düzeyini eşitle">
                    <Switch checked={c.audioNormalize} onChange={(audioNormalize) => set({ audioNormalize })} label="Ses düzeyini eşitle (loudnorm)" />
                  </SwitchLabel>
                  <SwitchLabel text="Baştaki sessizliği kırp">
                    <Switch checked={c.trimSilence} onChange={(trimSilence) => set({ trimSilence })} label="Baştaki sessizliği kırp" />
                  </SwitchLabel>
                  <SwitchLabel text="Kare kapak">
                    <Switch checked={c.squareThumbnail} onChange={(squareThumbnail) => set({ squareThumbnail })} label="Kapağı kare kırp" />
                  </SwitchLabel>
                </OptionRow>
              ) : null}
              {chapterSplit('Her bölümü ayrı parça yap')}
            </>
          ) : null}

          {tab === 'live' ? (
            <>
              <p className="muted tab-note">
                {info.liveStatus === 'is_upcoming'
                  ? 'Yayın henüz başlamadı. SaveKit başlamasını bekler ve bitene kadar kaydeder.'
                  : 'Kayıt yayın bitince ya da kuyrukta durdurunca tamamlanır.'}
              </p>
              {info.liveStatus === 'is_live' ? (
                <OptionRow label="Başlangıç">
                  <SwitchLabel text="Mümkünse yayının başından kaydet">
                    <Switch
                      checked={c.liveFromStart}
                      onChange={(liveFromStart) => set({ liveFromStart })}
                      label="Mümkünse yayının başından kaydet"
                    />
                  </SwitchLabel>
                </OptionRow>
              ) : null}
            </>
          ) : null}

          {tab === 'image' ? (
            <OptionRow label="Biçim">
              <Segmented
                name="image-format"
                size="sm"
                value={c.imageFormat}
                onChange={(imageFormat) => set({ imageFormat })}
                options={[
                  { value: 'original', label: 'Orijinal' },
                  { value: 'jpg', label: 'JPG' },
                  { value: 'png', label: 'PNG' },
                  { value: 'webp', label: 'WebP' },
                ]}
              />
            </OptionRow>
          ) : null}

          {tab === 'thumbnail' ? (
            <OptionRow label="Kapak">
              <SwitchLabel text="Kare kırp">
                <Switch checked={c.squareThumbnail} onChange={(squareThumbnail) => set({ squareThumbnail })} label="Kapağı kare kırp" />
              </SwitchLabel>
            </OptionRow>
          ) : null}

          {tab === 'subtitle' ? (
            <>
              <OptionRow label="Diller">
                <SubtitleChips info={info} selected={c.subs} onChange={(subs) => set({ subs })} />
              </OptionRow>
              <OptionRow label="Biçim">
                <Segmented
                  name="sub-format"
                  size="sm"
                  value={c.subFormat}
                  onChange={(subFormat) => set({ subFormat })}
                  options={[
                    { value: 'srt', label: 'SRT' },
                    { value: 'vtt', label: 'VTT' },
                    { value: 'ass', label: 'ASS' },
                  ]}
                />
                <SwitchLabel text="Otomatik altyazılar da olsun">
                  <Switch checked={c.autoSubs} onChange={(autoSubs) => set({ autoSubs })} label="Otomatik altyazıları dahil et" />
                </SwitchLabel>
              </OptionRow>
            </>
          ) : null}

          {tab === 'list' && developer ? (
            <OptionRow label="Aralık">
              <input
                className="input mono range-input"
                placeholder="ör. 1-10,15"
                value={c.playlistRange}
                onChange={(e) => set({ playlistRange: e.target.value })}
                aria-label="Liste aralığı"
              />
              <span className="muted text-small">Boş bırakırsan seçili öğelerin hepsi iner.</span>
            </OptionRow>
          ) : null}

          {hasManyItems(info) && PICKS_ITEMS.includes(tab) ? (
            <ItemPicker info={info} selected={c.items} onChange={(items) => set({ items })} />
          ) : null}

          {developer && info.platform === 'youtube' && (tab === 'video' || tab === 'audio') ? (
            <OptionRow label="Sponsorlar">
              <Segmented
                name="sponsor"
                size="sm"
                value={c.sponsor}
                onChange={(sponsor) => set({ sponsor })}
                options={[
                  { value: 'none', label: 'Dokunma' },
                  { value: 'remove', label: 'Kes' },
                  { value: 'mark', label: 'Bölüm olarak işaretle' },
                ]}
              />
            </OptionRow>
          ) : null}
        </motion.div>
      </AnimatePresence>
    </>
  );
}
