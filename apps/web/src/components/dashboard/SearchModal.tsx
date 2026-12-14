'use client';

import React, { useState, useEffect, useMemo, useRef } from 'react';
import { useDebouncedCallback } from 'use-debounce';
import { 
  Search, 
  FileText, 
  Folder, 
  Command, 
  X,
  History,
  ArrowRight,
  Loader2
} from 'lucide-react';
import { cn } from '@/lib/utils';
import { Node } from '@nexus/api/schema';
import { useRouter, useParams } from 'next/navigation';
import { searchWorkspace, type WorkspaceSearchResult } from '@/app/(dashboard)/w/[workspace_slug]/search-actions';

type ResultItem = {
  nodeId: string;
  title: string;
  icon: string | null;
  type?: Node['type'];
  snippet: string | null;
};

interface SearchModalProps {
  isOpen: boolean;
  onClose: () => void;
  nodes: Node[];
  businessId: string;
}

const MIN_REMOTE_QUERY = 2;

export default function SearchModal({ isOpen, onClose, nodes, businessId }: SearchModalProps) {
  const [query, setQuery] = useState('');
  const [remoteResults, setRemoteResults] = useState<WorkspaceSearchResult[]>([]);
  const [remoteQuery, setRemoteQuery] = useState('');
  const [isSearching, setIsSearching] = useState(false);
  const [remoteError, setRemoteError] = useState<string | null>(null);
  const [activeIndex, setActiveIndex] = useState(0);
  const requestIdRef = useRef(0);
  const listRef = useRef<HTMLDivElement>(null);
  const router = useRouter();
  const params = useParams();
  const workspace_slug = params?.workspace_slug as string;

  const trimmedQuery = query.trim();

  // Instant local title filter over already-loaded nodes.
  const filteredNodes = useMemo(() => {
    const q = trimmedQuery.toLowerCase();
    if (!q) return [];
    return nodes.filter(node => (node.title || '').toLowerCase().includes(q)).slice(0, 8);
  }, [nodes, trimmedQuery]);

  const runRemoteSearch = useDebouncedCallback(async (q: string) => {
    const requestId = ++requestIdRef.current;
    try {
      const res = await searchWorkspace(businessId, q);
      if (requestId !== requestIdRef.current) return; // a newer search superseded this one
      if (res.ok) {
        setRemoteResults(res.results);
        setRemoteError(null);
      } else {
        setRemoteResults([]);
        setRemoteError(res.error);
      }
      setRemoteQuery(q);
    } catch {
      if (requestId !== requestIdRef.current) return;
      setRemoteResults([]);
      setRemoteError('Search is unavailable right now.');
      setRemoteQuery(q);
    } finally {
      if (requestId === requestIdRef.current) setIsSearching(false);
    }
  }, 250);

  const handleQueryChange = (value: string) => {
    setQuery(value);
    setActiveIndex(0);
    const q = value.trim();
    if (q.length >= MIN_REMOTE_QUERY && businessId) {
      setIsSearching(true);
      runRemoteSearch(q);
    } else {
      // Invalidate any in-flight request and clear remote state.
      requestIdRef.current++;
      runRemoteSearch.cancel();
      setIsSearching(false);
      setRemoteResults([]);
      setRemoteQuery('');
      setRemoteError(null);
    }
  };

  // Remote results only count when they belong to the current query.
  const remoteIsCurrent = remoteQuery === trimmedQuery;

  const pageItems: ResultItem[] = useMemo(() => {
    const items: ResultItem[] = filteredNodes.map(n => ({
      nodeId: n.id, title: n.title || 'Untitled', icon: n.icon ?? null, type: n.type, snippet: null,
    }));
    if (remoteIsCurrent) {
      const seen = new Set(items.map(i => i.nodeId));
      for (const r of remoteResults) {
        if (r.matchedIn !== 'title' || seen.has(r.nodeId)) continue;
        seen.add(r.nodeId);
        items.push({ nodeId: r.nodeId, title: r.title, icon: r.icon, snippet: null });
      }
    }
    return items;
  }, [filteredNodes, remoteResults, remoteIsCurrent]);

  const contentItems: ResultItem[] = useMemo(() => {
    if (!remoteIsCurrent) return [];
    const seen = new Set(pageItems.map(i => i.nodeId));
    return remoteResults
      .filter(r => r.matchedIn === 'content' && !seen.has(r.nodeId))
      .map(r => ({ nodeId: r.nodeId, title: r.title, icon: r.icon, snippet: r.snippet }));
  }, [remoteResults, remoteIsCurrent, pageItems]);

  const allItems = useMemo(() => [...pageItems, ...contentItems], [pageItems, contentItems]);
  const clampedIndex = allItems.length === 0 ? -1 : Math.min(activeIndex, allItems.length - 1);

  const handleSelect = (nodeId: string) => {
    router.push(`/w/${workspace_slug}/n/${nodeId}`);
    onClose();
  };

  // Keyboard shortcuts: Escape closes, arrows move across both groups, Enter opens.
  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      } else if (e.key === 'ArrowDown' && allItems.length > 0) {
        e.preventDefault();
        setActiveIndex(i => (Math.min(i, allItems.length - 1) + 1) % allItems.length);
      } else if (e.key === 'ArrowUp' && allItems.length > 0) {
        e.preventDefault();
        setActiveIndex(i => (Math.min(i, allItems.length - 1) - 1 + allItems.length) % allItems.length);
      } else if (e.key === 'Enter' && clampedIndex >= 0) {
        e.preventDefault();
        router.push(`/w/${workspace_slug}/n/${allItems[clampedIndex].nodeId}`);
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose, allItems, clampedIndex, router, workspace_slug]);

  // Keep the highlighted row visible.
  useEffect(() => {
    if (clampedIndex < 0) return;
    listRef.current
      ?.querySelector<HTMLElement>(`[data-result-index="${clampedIndex}"]`)
      ?.scrollIntoView({ block: 'nearest' });
  }, [clampedIndex]);

  if (!isOpen) return null;

  const showRemoteSection = trimmedQuery.length >= MIN_REMOTE_QUERY;
  const remotePending = showRemoteSection && (isSearching || !remoteIsCurrent);
  const noResultsAtAll = trimmedQuery.length > 0 && allItems.length === 0 && !remotePending;

  const renderItem = (item: ResultItem, index: number) => {
    const active = index === clampedIndex;
    return (
      <button
        key={item.nodeId}
        id={`search-result-${index}`}
        data-result-index={index}
        role="option"
        aria-selected={active}
        onClick={() => handleSelect(item.nodeId)}
        onMouseMove={() => { if (!active) setActiveIndex(index); }}
        className={cn(
          "w-full flex items-center gap-4 px-4 py-3 hover:bg-hover rounded-xl group transition-all cursor-pointer text-left focus:bg-hover outline-none",
          active && "bg-hover"
        )}
      >
        <div className="w-8 h-8 shrink-0 flex items-center justify-center bg-background border border-border/5 rounded-lg group-hover:scale-110 transition-transform">
          {item.icon ? (
            <span className="text-lg">{item.icon}</span>
          ) : (
            item.type === 'folder' ? <Folder className="w-4 h-4 text-muted" /> : <FileText className="w-4 h-4 text-muted" />
          )}
        </div>
        <div className="flex-1 min-w-0 flex flex-col">
          <span className="text-[15px] font-bold text-foreground/80 group-hover:text-foreground truncate">
            {item.title || "Untitled"}
          </span>
          {item.snippet ? (
            <span className="text-[12px] text-foreground/50 font-medium line-clamp-2">
              {item.snippet}
            </span>
          ) : (
            <span className="text-[11px] text-foreground/50 font-medium flex items-center gap-1">
              {item.type ? `In Private / ${item.type}` : 'Title match'}
            </span>
          )}
        </div>
        <ArrowRight className={cn(
          "w-4 h-4 shrink-0 text-cta opacity-0 group-hover:opacity-100 transition-all scale-75 group-hover:scale-100",
          active && "opacity-100 scale-100"
        )} />
      </button>
    );
  };

  return (
    <div className="fixed inset-0 z-100 flex items-start justify-center pt-[20vh] bg-background/80 backdrop-blur-sm animate-in fade-in duration-300 px-4">
      <div className="w-full max-w-2xl bg-sidebar border border-border/10 shadow-popover rounded-2xl overflow-hidden flex flex-col animate-in slide-in-from-top-4 zoom-in-95 duration-500">
        
        {/* Search Bar */}
        <div className="flex items-center px-6 py-5 border-b border-border/5">
          <Search className="w-5 h-5 text-muted mr-4" />
          <input 
            autoFocus
            type="text"
            placeholder="Search for documents, folders..."
            value={query}
            onChange={(e) => handleQueryChange(e.target.value)}
            role="combobox"
            aria-expanded={allItems.length > 0}
            aria-controls="search-results"
            aria-activedescendant={clampedIndex >= 0 ? `search-result-${clampedIndex}` : undefined}
            className="flex-1 bg-transparent outline-none text-lg text-foreground placeholder:text-muted/40 font-medium"
          />
          <button onClick={onClose} className="p-1 hover:bg-hover rounded transition-colors text-muted">
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Results Area */}
        <div ref={listRef} id="search-results" role="listbox" className="flex-1 max-h-[50vh] overflow-y-auto custom-scrollbar p-2">
          {query.length === 0 && (
            <div className="p-4 space-y-4">
               <h4 className="text-[11px] font-bold uppercase tracking-widest text-muted/50 ml-2">Recent Searches</h4>
               <div className="flex flex-col gap-1">
                 <div className="flex items-center gap-3 px-3 py-2 text-sm text-muted/60 opacity-50 select-none italic font-medium">
                   <History className="w-4 h-4" /> No recent searches
                 </div>
               </div>
            </div>
          )}

          {noResultsAtAll && (
            <div className="p-12 text-center flex flex-col items-center space-y-3">
              <div className="w-12 h-12 bg-muted/5 rounded-full flex items-center justify-center">
                <Search className="w-6 h-6 text-muted/20" />
              </div>
              <p className="text-sm text-muted/50 font-medium italic">
                {remoteError && remoteIsCurrent ? remoteError : `No results found for "${trimmedQuery}"`}
              </p>
            </div>
          )}

          {pageItems.length > 0 && (
            <div className="flex flex-col gap-1">
              <h4 className="text-[11px] font-bold uppercase tracking-widest text-muted/50 ml-4 py-2 mt-2">Pages</h4>
              {pageItems.map((item, i) => renderItem(item, i))}
            </div>
          )}

          {showRemoteSection && !noResultsAtAll && (contentItems.length > 0 || remotePending || (remoteIsCurrent && pageItems.length > 0)) && (
            <div className="flex flex-col gap-1">
              <h4 className="text-[11px] font-bold uppercase tracking-widest text-muted/50 ml-4 py-2 mt-2 flex items-center gap-2">
                In page content
                {remotePending && <Loader2 className="w-3 h-3 animate-spin" aria-label="Searching" />}
              </h4>
              {contentItems.map((item, i) => renderItem(item, pageItems.length + i))}
              {remotePending && contentItems.length === 0 && (
                <div className="px-4 py-3 text-sm text-muted/50 italic">Searching page content…</div>
              )}
              {!remotePending && contentItems.length === 0 && (
                <div className="px-4 py-3 text-sm text-muted/50 italic">
                  {remoteError ?? 'No other pages mention this.'}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Footer Help */}
        <div className="px-6 py-4 border-t border-border/5 bg-background/20 flex items-center justify-between text-[11px] font-bold uppercase tracking-wider text-foreground/40">
          <div className="flex items-center gap-4">
            <span className="flex items-center gap-1.5"><Command className="w-3 h-3 text-cta/60" />K Search</span>
            <span className="flex items-center gap-1.5"><span className="text-cta/60">Esc</span> Close</span>
            <span className="flex items-center gap-1.5"><span className="text-cta/60">Enter</span> Select</span>
          </div>
          <div className="flex items-center gap-1 text-cta/60 tracking-widest text-[9px]">
             <span>Search by Nexus AI</span>
          </div>
        </div>
      </div>
    </div>
  );
}
