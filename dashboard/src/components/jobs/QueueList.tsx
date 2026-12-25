import { useMemo, useRef, type PointerEvent, type ReactNode } from 'react';
import { AnimatePresence, Reorder, motion, useDragControls, useReducedMotion } from 'motion/react';
import type { JobRecord } from '../../api';
import { EmptyQueue } from '../EmptyQueue';
import { rowVariants } from '../motionKit';
import { JobCard, type JobActions } from './JobCard';
import { groupQueue } from './jobStage';

interface Props {
  jobs: JobRecord[];
  actions: JobActions;
  childProgress: Record<string, { total: number; done: number }>;
  selectedIds: string[];
  cooldowns: Array<{ domain: string; remainingSec: number }>;
  /** Called while dragging (screen only) and once more with `commit` when the card is dropped. */
  onReorder: (ids: string[], commit: boolean) => void;
}

/**
 * The queue in three short groups: running, next in line (drag to reorder), waiting for something.
 * Group headings appear only when there is more than one group, so a single download stays quiet.
 */
export function QueueList({ jobs, actions, childProgress, selectedIds, cooldowns, onReorder }: Props) {
  const reduce = useReducedMotion();
  const { running, queued, waiting } = useMemo(() => groupQueue(jobs), [jobs]);
  const groups = Number(running.length > 0) + Number(queued.length > 0) + Number(waiting.length > 0);
  const rows = rowVariants(reduce);
  const shared = (job: JobRecord) => ({
    job,
    actions,
    cooldowns,
    items: childProgress[job.id],
    selected: selectedIds.includes(job.id),
  });

  if (jobs.length === 0) {
    return (
      <motion.div className="job-list" initial={{ opacity: 0 }} animate={{ opacity: 1, transition: { duration: 0.3, delay: 0.1 } }}>
        <EmptyQueue />
      </motion.div>
    );
  }

  const heading = (text: string, count: number, hint?: string) =>
    groups > 1 ? (
      <h3 className="queue-heading">
        {text} <span className="group-count">{count}</span>
        {hint ? <span className="queue-heading-hint">{hint}</span> : null}
      </h3>
    ) : null;

  const plain = (list: JobRecord[]) => (
    <div className="job-stack">
      <AnimatePresence mode="popLayout" initial={false}>
        {list.map((job, i) => (
          <motion.div key={job.id} layout={reduce ? false : 'position'} custom={i} variants={rows} initial="hidden" animate="show" exit="exit">
            <JobCard {...shared(job)} />
          </motion.div>
        ))}
      </AnimatePresence>
    </div>
  );

  const ids = queued.map((j) => j.id);
  return (
    <div className="job-list">
      {running.length > 0 ? (
        <section aria-label="Şu an inenler">
          {heading('Şu an', running.length)}
          {plain(running)}
        </section>
      ) : null}
      {queued.length > 0 ? (
        <section aria-label="Sıradakiler">
          {heading('Sırada', queued.length, queued.length > 1 ? 'Sürükleyerek sırala' : undefined)}
          <Reorder.Group as="div" axis="y" className="job-stack" values={ids} onReorder={(next: string[]) => onReorder(next, false)}>
            {queued.map((job, i) => (
              <DraggableCard key={job.id} id={job.id} enabled={queued.length > 1} onDrop={() => onReorder([], true)}>
                {(onGrip) => <JobCard {...shared(job)} place={i + 1} onGrip={onGrip} />}
              </DraggableCard>
            ))}
          </Reorder.Group>
        </section>
      ) : null}
      {waiting.length > 0 ? (
        <section aria-label="Bekleyenler">
          {heading('Bekliyor', waiting.length)}
          {plain(waiting)}
        </section>
      ) : null}
    </div>
  );
}

/** Dragging starts only from the grip, so text can be selected and the page can be scrolled by touch. */
function DraggableCard({
  id,
  enabled,
  onDrop,
  children,
}: {
  id: string;
  enabled: boolean;
  onDrop: () => void;
  children: (onGrip?: (e: PointerEvent) => void) => ReactNode;
}) {
  const controls = useDragControls();
  const reduce = useReducedMotion();
  const grip = useRef((e: PointerEvent) => controls.start(e)).current;
  return (
    <Reorder.Item
      as="div"
      value={id}
      dragListener={false}
      dragControls={controls}
      onDragEnd={onDrop}
      initial={reduce ? { opacity: 0 } : { opacity: 0, y: 10 }}
      animate={{ opacity: 1, y: 0 }}
      transition={reduce ? { duration: 0 } : { type: 'spring', stiffness: 520, damping: 46 }}
      whileDrag={{ scale: 1.012, zIndex: 5 }}
      className="job-drag"
    >
      {children(enabled ? grip : undefined)}
    </Reorder.Item>
  );
}
