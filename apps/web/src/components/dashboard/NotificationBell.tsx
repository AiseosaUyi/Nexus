'use client';

// In-app notification bell: unread badge, a popover of the newest calendar
// notifications addressed to the signed-in user, mark read on click, and
// "Mark all read". Polls the unread count every 60s while the tab is visible.
// Data: notification-actions.ts (needs migration 39 for read state).

import { useCallback, useEffect, useId, useRef, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import {
  AlertTriangle, Bell, CalendarClock, CheckCheck, CheckCircle2, Clock, MessageSquare, PenLine, UserPlus, Eye,
} from 'lucide-react';
import { badgeText, bellAriaLabel, notificationHref, relativeTime } from '@/lib/calendar/notification-feed';
import {
  listNotifications, markNotificationsRead, unreadCount, type NotificationItem,
} from '@/app/(dashboard)/w/[workspace_slug]/notification-actions';

const POLL_MS = 60_000;

const ICON: Record<string, typeof Bell> = {
  assigned: UserPlus,
  review_requested: Eye,
  approved: CheckCircle2,
  changes_requested: PenLine,
  comment: MessageSquare,
  due_tomorrow: Clock,
  overdue: AlertTriangle,
  client_review: MessageSquare,
  schedule_changed: CalendarClock,
};

interface Props {
  businessId: string;
  workspaceSlug: string;
  /** Extra classes for the trigger button (e.g. to match a sidebar row). */
  className?: string;
}

export default function NotificationBell({ businessId, workspaceSlug, className = '' }: Props) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [unread, setUnread] = useState(0);
  const [items, setItems] = useState<NotificationItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();
  const rootRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const panelId = useId();

  const refreshCount = useCallback(async () => {
    const res = await unreadCount(businessId);
    if (!res.error) setUnread(res.count);
  }, [businessId]);

  // Poll the count while the tab is visible; refresh on becoming visible again.
  useEffect(() => {
    let timer: ReturnType<typeof setInterval> | null = null;
    const start = () => {
      if (timer) return;
      timer = setInterval(() => void refreshCount(), POLL_MS);
    };
    const stop = () => {
      if (timer) clearInterval(timer);
      timer = null;
    };
    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        void refreshCount();
        start();
      } else stop();
    };
    void refreshCount();
    if (document.visibilityState === 'visible') start();
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      stop();
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [refreshCount]);

  const load = useCallback(() => {
    startTransition(async () => {
      const res = await listNotifications(businessId, 30);
      if (res.error) {
        setError('Could not load notifications.');
        return;
      }
      setError(null);
      setItems(res.items);
      setUnread(res.unread);
    });
  }, [businessId]);

  const close = useCallback((returnFocus = true) => {
    setOpen(false);
    if (returnFocus) buttonRef.current?.focus();
  }, []);

  // Outside click and Escape close; focus moves into the panel on open.
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) close(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        close();
      }
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    panelRef.current?.focus();
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open, close]);

  function toggle() {
    if (open) {
      close();
      return;
    }
    setOpen(true);
    load();
  }

  function openItem(item: NotificationItem) {
    if (!item.read) {
      setItems((prev) => prev?.map((i) => (i.id === item.id ? { ...i, read: true } : i)) ?? prev);
      setUnread((n) => Math.max(0, n - 1));
      void markNotificationsRead(businessId, [item.id]);
    }
    close(false);
    router.push(notificationHref(workspaceSlug, { publishDate: item.publishDate, nodeId: item.nodeId }));
  }

  function markAll() {
    setItems((prev) => prev?.map((i) => ({ ...i, read: true })) ?? prev);
    setUnread(0);
    startTransition(async () => {
      const res = await markNotificationsRead(businessId, 'all');
      if (res.error) {
        setError('Could not mark as read.');
        void refreshCount();
      }
    });
  }

  const badge = badgeText(unread);

  return (
    <div ref={rootRef} className="relative">
      <button
        ref={buttonRef}
        type="button"
        onClick={toggle}
        aria-label={bellAriaLabel(unread)}
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-controls={open ? panelId : undefined}
        className={`relative inline-flex items-center justify-center w-7 h-7 rounded-md text-foreground/50
          hover:text-foreground hover:bg-hover transition-colors cursor-pointer outline-none
          focus-visible:ring-2 focus-visible:ring-foreground/20 ${className}`}
      >
        <Bell className="w-4 h-4" strokeWidth={2} />
        {badge && (
          <span
            aria-hidden="true"
            className="absolute -top-0.5 -right-0.5 min-w-[16px] h-4 px-1 rounded-full bg-cta
              text-[9px] font-bold leading-4 text-center tabular-nums text-cta-foreground"
          >
            {badge}
          </span>
        )}
      </button>

      {open && (
        <div
          ref={panelRef}
          id={panelId}
          role="dialog"
          aria-label="Notifications"
          tabIndex={-1}
          className="absolute left-0 top-full mt-2 z-50 w-[min(22rem,calc(100vw-2rem))] max-h-[70vh] flex flex-col
            rounded-xl border border-border bg-card shadow-popover outline-none"
        >
          <div className="flex items-center justify-between gap-3 px-3 pt-3 pb-2">
            <span className="text-xs font-semibold text-foreground/70">Notifications</span>
            <button
              type="button"
              onClick={markAll}
              disabled={unread === 0 || isPending}
              className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-semibold text-foreground/60
                hover:text-foreground hover:bg-foreground/[0.06] disabled:opacity-40 disabled:cursor-default
                transition-colors cursor-pointer"
            >
              <CheckCheck className="w-3 h-3" strokeWidth={2.2} />
              Mark all read
            </button>
          </div>

          <div className="overflow-y-auto custom-scrollbar px-1.5 pb-1.5">
            {items === null ? (
              <p className="px-3 py-6 text-center text-xs text-foreground/40">{error ?? 'Loading…'}</p>
            ) : items.length === 0 ? (
              <p className="flex items-center justify-center gap-2 px-3 py-6 text-xs text-foreground/40">
                <CheckCircle2 className="w-3.5 h-3.5" strokeWidth={1.8} />
                No notifications yet
              </p>
            ) : (
              <ul className="space-y-0.5">
                {items.map((item) => {
                  const Icon = ICON[item.kind] ?? Bell;
                  return (
                    <li key={item.id}>
                      <button
                        type="button"
                        onClick={() => openItem(item)}
                        className={`w-full flex items-start gap-2.5 px-2.5 py-2 rounded-lg text-left transition-colors
                          cursor-pointer hover:bg-foreground/[0.05] focus-visible:bg-foreground/[0.05] outline-none
                          ${item.read ? '' : 'bg-foreground/[0.03]'}`}
                      >
                        <Icon
                          className={`w-3.5 h-3.5 mt-0.5 shrink-0 ${item.read ? 'text-foreground/30' : 'text-foreground/60'}`}
                          strokeWidth={1.8}
                        />
                        <span className="flex-1 min-w-0">
                          <span
                            className={`block text-[13px] leading-snug line-clamp-2 ${
                              item.read ? 'text-foreground/55' : 'text-foreground font-medium'
                            }`}
                          >
                            {item.label}
                          </span>
                          <span className="block text-[11px] text-foreground/35 tabular-nums mt-0.5">
                            {relativeTime(item.createdAt)}
                          </span>
                        </span>
                        {!item.read && (
                          <span className="mt-1.5 w-1.5 h-1.5 rounded-full bg-violet-500 shrink-0" aria-label="Unread" />
                        )}
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
            {items !== null && error && (
              <p role="alert" className="px-3 py-2 text-xs text-red-400">{error}</p>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
