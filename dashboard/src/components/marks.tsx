import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Ellipsis, Eraser } from 'lucide-react';
import { useState } from 'react';

import { api } from '../lib/api';
import { fmtDate } from '../lib/format';
import type { ManualStatus, Source } from '../lib/types';
import { useToast } from './toast';
import { Button, Field, Input, Menu, MenuItem, Modal, StatusIcon } from './ui';

export function useMark() {
  const queryClient = useQueryClient();
  const toast = useToast();
  return useMutation({
    mutationFn: (v: { studentId: string; name: string; date: string; status: ManualStatus | null; note?: string }) =>
      api.send(`/v1/admin/attendance/${encodeURIComponent(v.studentId)}/${v.date}`, 'PUT', { status: v.status, note: v.note ?? '' }),
    onSuccess: (_r, v) => {
      for (const key of ['day', 'student', 'reports']) void queryClient.invalidateQueries({ queryKey: [key] });
      toast({ tone: 'success', title: v.status ? `${v.name} marked ${v.status}` : `Staff mark removed for ${v.name}`, description: fmtDate(v.date) });
    },
    onError: (err) => toast({ tone: 'error', title: 'Could not save', description: err instanceof Error ? err.message : undefined }),
  });
}

/** "⋯" menu: staff can always override what the beacon said. */
export function MarkMenu({ studentId, name, date, source, compact }: { studentId: string; name: string; date: string; source: Source; compact?: boolean }) {
  const mark = useMark();
  const [noteFor, setNoteFor] = useState<ManualStatus | null>(null);
  const [note, setNote] = useState('');
  const save = (status: ManualStatus | null, n = '') => mark.mutate({ studentId, name, date, status, note: n });

  return (
    <>
      <Menu
        trigger={(open, toggle) =>
          compact ? (
            <button onClick={toggle} aria-expanded={open} aria-label={`Change attendance for ${name}`} className="rounded-lg p-1.5 text-ink-2 hover:bg-black/[0.06] hover:text-ink">
              <Ellipsis className="size-4" />
            </button>
          ) : (
            <Button size="sm" onClick={toggle} aria-expanded={open} loading={mark.isPending}>
              Change
            </Button>
          )
        }
      >
        {(close) => (
          <>
            <p className="px-2.5 pt-1 pb-1.5 text-xs font-medium text-ink-2">Staff mark · {fmtDate(date)}</p>
            <MenuItem icon={<StatusIcon status="present" />} onClick={() => (close(), save('present', 'Marked by staff'))}>
              Mark present
            </MenuItem>
            <MenuItem icon={<StatusIcon status="absent" />} onClick={() => (close(), save('absent'))}>
              Mark absent
            </MenuItem>
            <MenuItem icon={<StatusIcon status="excused" />} onClick={() => (close(), setNote(''), setNoteFor('excused'))}>
              Excuse (leave)…
            </MenuItem>
            {source === 'manual' && (
              <>
                <div className="my-1 h-px bg-line" />
                <MenuItem icon={<Eraser className="size-4 text-ink-2" />} onClick={() => (close(), save(null))}>
                  Remove staff mark
                </MenuItem>
              </>
            )}
          </>
        )}
      </Menu>
      <Modal
        open={noteFor !== null}
        onClose={() => setNoteFor(null)}
        title={`Excuse ${name}`}
        subtitle={`${fmtDate(date)}. Excused days do not count against the attendance rate.`}
        footer={
          <>
            <Button variant="ghost" onClick={() => setNoteFor(null)}>
              Cancel
            </Button>
            <Button
              variant="primary"
              loading={mark.isPending}
              onClick={() => {
                save('excused', note.trim());
                setNoteFor(null);
              }}
            >
              Save
            </Button>
          </>
        }
      >
        <Field label="Reason (optional)">
          <Input value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Medical leave" maxLength={200} />
        </Field>
      </Modal>
    </>
  );
}
