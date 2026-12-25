import { useCallback, useEffect, useState } from 'react';
import { apiRequest, type JobRecord } from '../api';
import type { Remove } from '../design/undo';
import type { JobActions } from '../components/jobs/JobCard';
import { Browse } from '../components/library/Browse';
import { Duplicates } from '../components/library/Duplicates';
import type { DuplicateGroup, LibraryItem } from '../components/library/model';
import { Storage } from '../components/library/Storage';
import type { ToastInput } from '../components/Toasts';
import { Segmented } from '../components/ui';
import { HistoryView } from './HistoryView';

export type LibraryTab = 'items' | 'history' | 'duplicates' | 'storage';

interface Props {
  title: string;
  developer: boolean;
  tab: LibraryTab;
  onTab: (tab: LibraryTab) => void;
  jobs: JobRecord[];
  statusLabel: (status: string) => string;
  actions: JobActions;
  onRetry: (ids: string[]) => void;
  onRemoveJobs: (ids: string[], withFiles?: boolean) => void;
  /** Grows whenever files came or went. */
  revision: number;
  onChanged: () => void;
  hidden: ReadonlySet<string>;
  remove: Remove;
  toast: (t: ToastInput) => void;
  onError: (prefix: string, err: unknown) => void;
  onJobsChanged: () => void;
  onGoQueue: () => void;
}

/** Simple mode is one shelf of covers. Developer options add history, duplicates and storage. */
export function LibraryPage(p: Props) {
  const { developer, revision, onError } = p;
  const tab = developer ? p.tab : 'items';
  const [groups, setGroups] = useState<DuplicateGroup[] | null>(null);

  useEffect(() => {
    if (!developer) return;
    let live = true;
    apiRequest<{ groups: DuplicateGroup[] }>('/api/library/duplicates').then(
      (res) => live && setGroups(res.groups ?? []),
      () => live && setGroups([]),
    );
    return () => {
      live = false;
    };
  }, [developer, revision]);

  const reveal = useCallback(
    (item: Pick<LibraryItem, 'id'>) =>
      void apiRequest(`/api/library/${item.id}/open`, { method: 'POST', body: JSON.stringify({ reveal: true }) }).catch((err) => onError('Klasör açılamadı', err)),
    [onError],
  );

  return (
    <>
      <header className="page-header">
        <div>
          <h2 className="page-title">{p.title}</h2>
          <p className="page-sub">İndirdiğin her şey burada. Aç, bul, düzenle.</p>
        </div>
      </header>
      {developer ? (
        <div className="page-tabs">
          <Segmented
            name="library-tab"
            value={tab}
            onChange={p.onTab}
            options={[
              { value: 'items', label: 'Dosyalar' },
              { value: 'history', label: 'İndirme geçmişi' },
              { value: 'duplicates', label: 'Yinelenenler', hint: groups?.length || undefined },
              { value: 'storage', label: 'Depolama' },
            ]}
          />
        </div>
      ) : null}
      {tab === 'items' ? (
        <Browse
          developer={developer}
          revision={revision}
          hidden={p.hidden}
          remove={p.remove}
          toast={p.toast}
          onError={onError}
          onJobsChanged={p.onJobsChanged}
          onChanged={p.onChanged}
          onGoQueue={p.onGoQueue}
        />
      ) : tab === 'history' ? (
        <HistoryView jobs={p.jobs} statusLabel={p.statusLabel} actions={p.actions} onRetry={p.onRetry} onRemove={p.onRemoveJobs} />
      ) : tab === 'duplicates' ? (
        <Duplicates groups={groups} hidden={p.hidden} remove={p.remove} onReveal={reveal} onDone={p.onChanged} />
      ) : (
        <Storage revision={revision} hidden={p.hidden} remove={p.remove} onReveal={reveal} onError={onError} onChanged={p.onChanged} />
      )}
    </>
  );
}
