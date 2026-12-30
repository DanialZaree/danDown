'use client';

import { Clock } from 'lucide-react';
import { useEffect, useState } from 'react';

import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Field, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { updateQueue, type DownloadQueue } from '@/lib/queues';

import type { PostDownloadAction } from '@/lib/app-settings';

export function QueueSettingsDialog({
  open,
  onOpenChange,
  queue,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  queue: DownloadQueue | null;
}) {
  const [maxConcurrent, setMaxConcurrent] = useState(16);
  const [scheduleEnabled, setScheduleEnabled] = useState(false);
  const [startTime, setStartTime] = useState('02:00');
  const [stopTime, setStopTime] = useState('07:00');
  const [postAction, setPostAction] = useState<PostDownloadAction>('none');

  useEffect(() => {
    if (!queue) return;
    setMaxConcurrent(queue.maxConcurrent);
    setScheduleEnabled(queue.scheduleEnabled);
    setStartTime(queue.startTime);
    setStopTime(queue.stopTime);
    setPostAction(queue.postAction);
  }, [queue, open]);

  if (!queue) return null;

  const handleSave = () => {
    updateQueue(queue.id, {
      maxConcurrent: Math.max(1, Math.min(16, Math.round(maxConcurrent) || 16)),
      scheduleEnabled,
      startTime,
      stopTime,
      postAction,
    });
    onOpenChange(false);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="border-border bg-card max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-sm font-semibold">
            <Clock className="h-4 w-4" />
            <span>Queue Settings — {queue.name}</span>
          </DialogTitle>
          <DialogDescription className="text-muted-foreground text-xs">
            Control sequential concurrency, scheduled night windows, and completion actions.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4 text-xs">
          <div className="border-border bg-background flex items-center justify-between gap-4 rounded-xl border px-3 py-2.5">
            <div>
              <div className="text-foreground font-medium">Max concurrent downloads</div>
              <div className="text-muted-foreground text-[11px]">
                Set to 1 to download files strictly one by one
              </div>
            </div>
            <Input
              type="number"
              min={1}
              max={16}
              value={maxConcurrent}
              onChange={(e) => setMaxConcurrent(Number(e.target.value) || 1)}
              className="bg-input border-border text-foreground focus-visible:border-foreground/30 h-8 w-16 rounded-md border px-2 text-right text-xs tabular-nums shadow-none focus-visible:ring-0"
            />
          </div>

          <div className="border-border bg-background space-y-3 rounded-xl border p-3">
            <div className="flex items-center justify-between">
              <div>
                <div className="text-foreground font-medium">Night / Timed Scheduler</div>
                <div className="text-muted-foreground text-[11px]">
                  Automatically start & stop this queue daily
                </div>
              </div>
              <Switch checked={scheduleEnabled} onCheckedChange={setScheduleEnabled} />
            </div>

            {scheduleEnabled && (
              <div className="grid grid-cols-2 gap-3 pt-1">
                <Field className="gap-1">
                  <FieldLabel
                    id="queue-start-time-label"
                    htmlFor="queue-start-time"
                    className="text-muted-foreground text-[11px] font-normal"
                  >
                    Start at
                  </FieldLabel>
                  <Input
                    id="queue-start-time"
                    type="time"
                    aria-labelledby="queue-start-time-label"
                    value={startTime}
                    onChange={(e) => setStartTime(e.target.value || '00:00')}
                    className="bg-input border-border text-foreground focus-visible:border-foreground/30 h-8 w-full rounded-md border px-2.5 text-xs tabular-nums shadow-none focus-visible:ring-0"
                  />
                </Field>
                <Field className="gap-1">
                  <FieldLabel
                    id="queue-stop-time-label"
                    htmlFor="queue-stop-time"
                    className="text-muted-foreground text-[11px] font-normal"
                  >
                    Stop at
                  </FieldLabel>
                  <Input
                    id="queue-stop-time"
                    type="time"
                    aria-labelledby="queue-stop-time-label"
                    value={stopTime}
                    onChange={(e) => setStopTime(e.target.value || '00:00')}
                    className="bg-input border-border text-foreground focus-visible:border-foreground/30 h-8 w-full rounded-md border px-2.5 text-xs tabular-nums shadow-none focus-visible:ring-0"
                  />
                </Field>
              </div>
            )}
          </div>

          <div className="border-border bg-background flex items-center justify-between gap-4 rounded-xl border px-3 py-2.5">
            <div>
              <div className="text-foreground font-medium">When queue finishes</div>
              <div className="text-muted-foreground text-[11px]">
                Runs after all items in this queue complete
              </div>
            </div>
            <Select
              value={postAction}
              onValueChange={(v) => setPostAction(v as PostDownloadAction)}
            >
              <SelectTrigger className="!h-8 w-40 text-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="none">Do nothing</SelectItem>
                <SelectItem value="notify">Show notification</SelectItem>
                <SelectItem value="quit">Quit danDown</SelectItem>
                <SelectItem value="sleep">Sleep PC</SelectItem>
                <SelectItem value="shutdown">Shut down PC</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </div>

        <DialogFooter>
          <Button type="button" variant="ghost" size="sm" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button
            type="button"
            size="sm"
            onClick={handleSave}
            className="bg-primary text-primary-foreground hover:bg-primary/90"
          >
            Save queue settings
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
