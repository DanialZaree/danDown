'use client';

import { Calendar as CalendarIcon, ChevronLeft, ChevronRight, Clock, X } from 'lucide-react';
import { useMemo, useState } from 'react';

import { Button } from '@/components/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { cn } from '@/lib/utils';

const WEEKDAYS = ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'];
const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function parse24h(val?: string): { hour12: number; minute: number; period: 'AM' | 'PM' } {
  const [hRaw = '0', mRaw = '0'] = (val || '00:00').split(':');
  const h24 = Math.max(0, Math.min(23, Number.parseInt(hRaw, 10) || 0));
  const minute = Math.max(0, Math.min(59, Number.parseInt(mRaw, 10) || 0));
  const period: 'AM' | 'PM' = h24 >= 12 ? 'PM' : 'AM';
  const hour12 = h24 % 12 === 0 ? 12 : h24 % 12;
  return { hour12, minute, period };
}

function to24h(hour12: number, minute: number, period: 'AM' | 'PM'): string {
  let h24 = hour12 % 12;
  if (period === 'PM') h24 += 12;
  return `${pad2(h24)}:${pad2(minute)}`;
}

function format12hLabel(val?: string): string {
  const { hour12, minute, period } = parse24h(val);
  return `${pad2(hour12)}:${pad2(minute)} ${period}`;
}

export function TimePicker({
  id,
  value,
  onChange,
  ariaLabelledBy,
  className,
}: {
  id?: string;
  value: string;
  onChange: (next24h: string) => void;
  ariaLabelledBy?: string;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const { hour12, minute, period } = parse24h(value);

  const hours = [12, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
  const minutes = [0, 5, 10, 15, 20, 25, 30, 35, 40, 45, 50, 55];

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          id={id}
          type="button"
          variant="outline"
          aria-labelledby={ariaLabelledBy}
          className={cn(
            'bg-input border-border text-foreground hover:bg-accent/60 h-8 w-full justify-between px-2.5 text-xs font-normal tabular-nums shadow-none',
            className,
          )}
        >
          <span>{format12hLabel(value)}</span>
          <Clock className="text-muted-foreground h-3.5 w-3.5 shrink-0" />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        className="border-border bg-popover w-56 p-2.5"
        align="start"
        onWheel={(e) => e.stopPropagation()}
        onTouchMove={(e) => e.stopPropagation()}
      >
        <div className="grid grid-cols-3 gap-1.5 text-xs">
          <div>
            <div className="text-muted-foreground mb-1 text-center text-[10px] font-medium uppercase">
              Hr
            </div>
            <div
              onWheel={(e) => e.stopPropagation()}
              className="max-h-40 space-y-0.5 overflow-y-auto overscroll-contain [-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
            >
              {hours.map((h) => (
                <button
                  key={h}
                  type="button"
                  onClick={() => onChange(to24h(h, minute, period))}
                  className={cn(
                    'w-full rounded-md py-1 text-center tabular-nums transition-colors',
                    h === hour12
                      ? 'bg-primary text-primary-foreground font-medium'
                      : 'text-foreground hover:bg-accent',
                  )}
                >
                  {pad2(h)}
                </button>
              ))}
            </div>
          </div>

          <div>
            <div className="text-muted-foreground mb-1 text-center text-[10px] font-medium uppercase">
              Min
            </div>
            <div
              onWheel={(e) => e.stopPropagation()}
              className="max-h-40 space-y-0.5 overflow-y-auto overscroll-contain [-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
            >
              {minutes.map((m) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => onChange(to24h(hour12, m, period))}
                  className={cn(
                    'w-full rounded-md py-1 text-center tabular-nums transition-colors',
                    m === minute
                      ? 'bg-primary text-primary-foreground font-medium'
                      : 'text-foreground hover:bg-accent',
                  )}
                >
                  {pad2(m)}
                </button>
              ))}
            </div>
          </div>

          <div>
            <div className="text-muted-foreground mb-1 text-center text-[10px] font-medium uppercase">
              AM/PM
            </div>
            <div className="space-y-1">
              {(['AM', 'PM'] as const).map((p) => (
                <button
                  key={p}
                  type="button"
                  onClick={() => onChange(to24h(hour12, minute, p))}
                  className={cn(
                    'w-full rounded-md py-1.5 text-center text-xs transition-colors',
                    p === period
                      ? 'bg-primary text-primary-foreground font-medium'
                      : 'text-foreground hover:bg-accent',
                  )}
                >
                  {p}
                </button>
              ))}
            </div>
          </div>
        </div>

        <div className="border-border mt-2 flex items-center justify-between border-t pt-2">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-6 px-2 text-[11px]"
            onClick={() => {
              const now = new Date();
              onChange(`${pad2(now.getHours())}:${pad2(now.getMinutes())}`);
            }}
          >
            Now
          </Button>
          <Button
            type="button"
            size="sm"
            className="h-6 px-2.5 text-[11px]"
            onClick={() => setOpen(false)}
          >
            Done
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}

export function DateTimePicker({
  id,
  value,
  onChange,
  placeholder = 'Pick date & time',
  className,
}: {
  id?: string;
  value: string;
  onChange: (nextLocalIso: string) => void;
  placeholder?: string;
  className?: string;
}) {
  const [open, setOpen] = useState(false);

  const parsed = useMemo(() => {
    if (!value) return null;
    const d = new Date(value);
    return Number.isNaN(d.getTime()) ? null : d;
  }, [value]);

  const today = useMemo(() => {
    const d = new Date();
    d.setHours(0, 0, 0, 0);
    return d;
  }, []);

  const [viewYear, setViewYear] = useState(() => (parsed ?? new Date()).getFullYear());
  const [viewMonth, setViewMonth] = useState(() => (parsed ?? new Date()).getMonth());

  const currentTime = parsed ? `${pad2(parsed.getHours())}:${pad2(parsed.getMinutes())}` : '09:00';

  const days = useMemo(() => {
    const firstDow = new Date(viewYear, viewMonth, 1).getDay();
    const totalDays = new Date(viewYear, viewMonth + 1, 0).getDate();
    const cells: (number | null)[] = [];
    for (let i = 0; i < firstDow; i += 1) cells.push(null);
    for (let d = 1; d <= totalDays; d += 1) cells.push(d);
    return cells;
  }, [viewYear, viewMonth]);

  const emit = (y: number, m: number, d: number, time24: string) => {
    onChange(`${y}-${pad2(m + 1)}-${pad2(d)}T${time24}`);
  };

  const formattedLabel = parsed
    ? `${MONTHS[parsed.getMonth()].slice(0, 3)} ${parsed.getDate()}, ${parsed.getFullYear()} · ${format12hLabel(currentTime)}`
    : '';

  const prevMonth = () => {
    if (viewMonth === 0) {
      setViewMonth(11);
      setViewYear((y) => y - 1);
    } else {
      setViewMonth((m) => m - 1);
    }
  };

  const nextMonth = () => {
    if (viewMonth === 11) {
      setViewMonth(0);
      setViewYear((y) => y + 1);
    } else {
      setViewMonth((m) => m + 1);
    }
  };

  return (
    <div className="flex items-center gap-1.5">
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <Button
            id={id}
            type="button"
            variant="outline"
            className={cn(
              'bg-input border-border hover:bg-accent/60 h-9 flex-1 justify-start gap-2 px-3 text-left text-xs font-normal tabular-nums shadow-none',
              !formattedLabel && 'text-muted-foreground',
              className,
            )}
          >
            <CalendarIcon className="text-muted-foreground h-3.5 w-3.5 shrink-0" />
            <span className="truncate">{formattedLabel || placeholder}</span>
          </Button>
        </PopoverTrigger>
        <PopoverContent className="border-border bg-popover w-72 p-3" align="start">
          <div className="mb-2 flex items-center justify-between">
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="h-7 w-7"
              onClick={prevMonth}
              aria-label="Previous month"
            >
              <ChevronLeft className="h-4 w-4" />
            </Button>
            <div className="text-foreground text-xs font-medium">
              {MONTHS[viewMonth]} {viewYear}
            </div>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="h-7 w-7"
              onClick={nextMonth}
              aria-label="Next month"
            >
              <ChevronRight className="h-4 w-4" />
            </Button>
          </div>

          <div className="mb-1 grid grid-cols-7 gap-0.5 text-center">
            {WEEKDAYS.map((w) => (
              <div key={w} className="text-muted-foreground py-1 text-[10px] font-medium">
                {w}
              </div>
            ))}
          </div>

          <div className="grid grid-cols-7 gap-0.5">
            {days.map((day, idx) => {
              if (!day) return <div key={`empty-${idx}`} className="h-7" />;
              const cellDate = new Date(viewYear, viewMonth, day);
              const isPast = cellDate < today;
              const isSelected =
                parsed &&
                parsed.getFullYear() === viewYear &&
                parsed.getMonth() === viewMonth &&
                parsed.getDate() === day;
              const isToday =
                today.getFullYear() === viewYear &&
                today.getMonth() === viewMonth &&
                today.getDate() === day;

              return (
                <button
                  key={day}
                  type="button"
                  disabled={isPast}
                  onClick={() => emit(viewYear, viewMonth, day, currentTime)}
                  className={cn(
                    'h-7 rounded-md text-xs tabular-nums transition-colors',
                    isSelected
                      ? 'bg-primary text-primary-foreground font-medium'
                      : isToday
                        ? 'border-primary/50 text-foreground hover:bg-accent border'
                        : 'text-foreground hover:bg-accent',
                    isPast && 'text-muted-foreground/40 pointer-events-none',
                  )}
                >
                  {day}
                </button>
              );
            })}
          </div>

          <div className="border-border mt-3 flex items-center justify-between gap-2 border-t pt-2.5">
            <span className="text-muted-foreground text-[11px]">Time</span>
            <div className="w-36">
              <TimePicker
                value={currentTime}
                onChange={(t) => {
                  const base = parsed ?? new Date();
                  emit(base.getFullYear(), base.getMonth(), base.getDate(), t);
                }}
              />
            </div>
          </div>

          <div className="mt-2 flex items-center justify-between">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-6 px-2 text-[11px]"
              onClick={() => {
                onChange('');
                setOpen(false);
              }}
            >
              Clear
            </Button>
            <Button
              type="button"
              size="sm"
              className="h-6 px-2.5 text-[11px]"
              onClick={() => setOpen(false)}
            >
              Done
            </Button>
          </div>
        </PopoverContent>
      </Popover>

      {value && (
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="text-muted-foreground hover:text-foreground h-9 w-9 shrink-0"
          onClick={() => onChange('')}
          title="Clear scheduled time"
          aria-label="Clear scheduled time"
        >
          <X className="h-3.5 w-3.5" />
        </Button>
      )}
    </div>
  );
}
