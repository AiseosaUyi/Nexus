'use client';

// Post templates menu: "New from template" (creates a post on `defaultDate`)
// and, when `entryId` is given, "Save this post as a template". Meant for the
// calendar header and the post panel.

import { useEffect, useRef, useState, useTransition } from 'react';
import { ChevronDown, LayoutTemplate, Loader2, Plus, Trash2 } from 'lucide-react';
import { cn } from '@/lib/utils';
import {
  createEntryFromTemplate,
  deleteTemplate,
  listTemplates,
  saveTemplateFromEntry,
  type CalendarTemplate,
} from '@/app/(dashboard)/w/[workspace_slug]/template-actions';
import type { CalendarEntryWithNode } from './ContentCalendar';

interface TemplatePickerProps {
  businessId: string;
  /** Date for posts made from a template; null makes an unscheduled idea. */
  defaultDate?: string | null;
  /** When set, the menu also offers "Save this post as a template". */
  entryId?: string | null;
  /** Called with the new post. The picker already announces its page to the sidebar. */
  onCreated?: (entry: CalendarEntryWithNode) => void;
  /** Called after a template is saved from this post. */
  onSaved?: (template: CalendarTemplate) => void;
  align?: 'left' | 'right';
  /** Icon-only trigger, for a toolbar. */
  compact?: boolean;
  className?: string;
}

export default function TemplatePicker({
  businessId,
  defaultDate = null,
  entryId = null,
  onCreated,
  onSaved,
  align = 'right',
  compact = false,
  className,
}: TemplatePickerProps) {
  const [open, setOpen] = useState(false);
  const [templates, setTemplates] = useState<CalendarTemplate[] | null>(null);
  const [canManage, setCanManage] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [naming, setNaming] = useState(false);
  const [name, setName] = useState('');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [savedMsg, setSavedMsg] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const ref = useRef<HTMLDivElement>(null);

  // Load when the menu opens (and again each time, so new templates show).
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    listTemplates(businessId).then((r) => {
      if (cancelled) return;
      if (r.ok) {
        setTemplates(r.templates);
        setCanManage(r.canManage);
      } else {
        setError(r.error);
        setTemplates([]);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [open, businessId]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) close();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  function close() {
    setOpen(false);
    setNaming(false);
    setName('');
    setError(null);
    setSavedMsg(null);
  }

  const applyTemplate = (t: CalendarTemplate) => {
    setBusyId(t.id);
    setError(null);
    startTransition(async () => {
      const r = await createEntryFromTemplate(t.id, defaultDate);
      setBusyId(null);
      if ('data' in r && r.data) {
        if (r.node) window.dispatchEvent(new CustomEvent('nexus:node-created', { detail: { node: r.node } }));
        onCreated?.(r.data as CalendarEntryWithNode);
        close();
      } else {
        setError(('error' in r && r.error) || 'Could not create the post.');
      }
    });
  };

  const remove = (t: CalendarTemplate) => {
    setBusyId(t.id);
    startTransition(async () => {
      const r = await deleteTemplate(t.id);
      setBusyId(null);
      if (r.ok) setTemplates((prev) => (prev ?? []).filter((x) => x.id !== t.id));
      else setError(r.error);
    });
  };

  const save = () => {
    if (!entryId || !name.trim()) return;
    setError(null);
    startTransition(async () => {
      const r = await saveTemplateFromEntry(entryId, name);
      if (r.ok) {
        setTemplates((prev) => [...(prev ?? []), r.template].sort((a, b) => a.name.localeCompare(b.name)));
        setNaming(false);
        setName('');
        setSavedMsg(`Saved as “${r.template.name}”`);
        onSaved?.(r.template);
      } else {
        setError(r.error);
      }
    });
  };

  return (
    <div className={cn('relative', className)} ref={ref}>
      <button
        onClick={() => (open ? close() : setOpen(true))}
        aria-expanded={open}
        aria-haspopup="menu"
        aria-label={compact ? 'Templates' : undefined}
        title={compact ? 'Templates' : undefined}
        className={
          compact
            ? cn('w-7 h-7 flex items-center justify-center rounded text-muted hover:text-foreground hover:bg-hover transition-colors cursor-pointer', open && 'bg-hover text-foreground')
            : 'flex items-center gap-1.5 px-3 py-1.5 text-[13px] font-medium border border-border rounded-lg text-foreground/60 hover:text-foreground hover:bg-hover transition-colors cursor-pointer'
        }
      >
        <LayoutTemplate className={compact ? 'w-4 h-4' : 'w-3.5 h-3.5'} />
        {!compact && (
          <>
            Templates
            <ChevronDown className="w-3 h-3 opacity-60" />
          </>
        )}
      </button>

      {open && (
        <div
          role="menu"
          className={cn(
            'absolute top-full mt-1 z-[110] w-[280px] bg-background border border-border rounded-xl shadow-popover animate-in fade-in zoom-in-95 duration-100',
            align === 'right' ? 'right-0' : 'left-0'
          )}
        >
          <div className="px-3 pt-2.5 pb-1 text-[10px] font-bold uppercase tracking-widest text-foreground/30">
            New from template
          </div>
          <div className="p-1.5 pt-0.5 max-h-[280px] overflow-y-auto custom-scrollbar">
            {templates === null ? (
              <div className="flex items-center gap-2 px-2 py-2 text-[13px] text-muted">
                <Loader2 className="w-3.5 h-3.5 animate-spin" /> Loading
              </div>
            ) : templates.length === 0 ? (
              <p className="px-2 py-2 text-[13px] text-muted">
                No templates yet.{entryId && canManage ? ' Save this post as one below.' : ''}
              </p>
            ) : (
              templates.map((t) => (
                <div key={t.id} className="group/tpl flex items-center rounded-lg hover:bg-hover transition-colors">
                  <button
                    role="menuitem"
                    disabled={pending}
                    onClick={() => applyTemplate(t)}
                    className="flex-1 min-w-0 text-left px-2 py-1.5 cursor-pointer disabled:cursor-wait"
                  >
                    <span className="flex items-center gap-2 text-[13px] text-foreground/85 truncate">
                      {busyId === t.id && <Loader2 className="w-3 h-3 animate-spin shrink-0" />}
                      {t.name}
                    </span>
                    {(t.title || t.tags) && (
                      <span className="block text-[11px] text-muted truncate">
                        {[t.title, t.tags].filter(Boolean).join(' · ')}
                      </span>
                    )}
                  </button>
                  {canManage && (
                    <button
                      onClick={() => remove(t)}
                      disabled={pending}
                      aria-label={`Delete template ${t.name}`}
                      title="Delete template"
                      className="opacity-0 group-hover/tpl:opacity-100 focus:opacity-100 p-1.5 mr-1 rounded text-muted hover:text-red-500 transition-opacity cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              ))
            )}
          </div>

          {entryId && canManage && (
            <div className="border-t border-border p-1.5">
              {naming ? (
                <form
                  className="flex items-center gap-1.5 p-1"
                  onSubmit={(e) => {
                    e.preventDefault();
                    save();
                  }}
                >
                  <input
                    autoFocus
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    maxLength={80}
                    placeholder="Template name"
                    className="flex-1 min-w-0 bg-sidebar/50 border border-border rounded-lg px-2.5 py-1.5 text-[13px] text-foreground placeholder:text-muted outline-none focus:border-cta/40 transition-colors"
                  />
                  <button
                    type="submit"
                    disabled={pending || !name.trim()}
                    className="flex items-center gap-1 px-3 py-1.5 rounded-lg text-[12px] font-bold bg-cta text-cta-foreground hover:bg-cta/90 disabled:opacity-50 cursor-pointer disabled:cursor-not-allowed"
                  >
                    {pending && <Loader2 className="w-3 h-3 animate-spin" />}
                    Save
                  </button>
                </form>
              ) : (
                <button
                  onClick={() => setNaming(true)}
                  className="w-full flex items-center gap-2 px-2 py-1.5 rounded-lg text-[13px] text-foreground/80 hover:bg-hover cursor-pointer transition-colors"
                >
                  <Plus className="w-3.5 h-3.5 text-muted" />
                  Save this post as a template
                </button>
              )}
            </div>
          )}

          {(error || savedMsg) && (
            <p className={cn('px-3 pb-2.5 text-[12px]', error ? 'text-red-500' : 'text-muted')}>{error ?? savedMsg}</p>
          )}
        </div>
      )}
    </div>
  );
}
