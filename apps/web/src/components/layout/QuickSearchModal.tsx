import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { Activity, BookMarked, BookOpen, Boxes, Network, Search } from 'lucide-react';
import { apiFetch } from '../../lib/api';

interface SearchResponse {
  data: {
    assets: Array<{ id: string; hostname: string; assetTag: string; type: string }>;
    ips: Array<{ id: string; ipAddress: string }>;
    monitors: Array<{ id: string; name: string; target: string; currentState: string }>;
    runbooks: Array<{ id: string; title: string; category: string }>;
    documents?: Array<{ id: string; title: string; slug: string; docType: string }>;
    glossary?: Array<{ id: string; term: string; expansion: string | null; definitionId: string }>;
  };
}

export function QuickSearchModal({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}) {
  const [q, setQ] = useState('');
  const navigate = useNavigate();

  useEffect(() => {
    if (!open) setQ('');
  }, [open]);

  const searchQuery = useQuery({
    queryKey: ['quick-search', q],
    queryFn: () => apiFetch<SearchResponse>(`/api/v1/search?q=${encodeURIComponent(q)}`),
    enabled: open && q.trim().length > 0,
  });

  if (!open) return null;

  const jump = (path: string) => {
    onClose();
    navigate(path);
  };

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center bg-black/70 pt-24 px-4 backdrop-blur-xs">
      <div className="fixed inset-0" onClick={onClose} />
      <div className="relative z-10 w-full max-w-lg rounded-2xl border border-slate-800 bg-slate-950 shadow-2xl overflow-hidden">
        <div className="flex items-center gap-2 border-b border-slate-800 px-4 py-3">
          <Search className="h-4 w-4 text-slate-400" />
          <input
            autoFocus
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Ketik hostname, tag IOH-..., IP, atau nama monitor..."
            className="flex-1 bg-transparent text-sm text-slate-100 placeholder:text-slate-500 focus:outline-none"
          />
          <kbd className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] font-mono text-slate-400">
            ESC
          </kbd>
        </div>

        <div className="max-h-80 overflow-y-auto p-3 space-y-3 text-xs">
          {!q.trim() ? (
            <p className="py-6 text-center text-slate-500">Mulai mengetik untuk mencari...</p>
          ) : searchQuery.isLoading ? (
            <p className="py-6 text-center text-slate-400">Mencari...</p>
          ) : (
            <>
              {(searchQuery.data?.data.assets ?? []).map((a) => (
                <button
                  key={a.id}
                  type="button"
                  onClick={() => jump('/assets')}
                  className="flex w-full items-center justify-between rounded-lg px-3 py-2 hover:bg-slate-900 text-left"
                >
                  <span className="inline-flex items-center gap-2">
                    <Boxes className="h-3.5 w-3.5 text-sky-400" />
                    <span className="font-medium">{a.hostname}</span>
                  </span>
                  <span className="font-mono text-slate-400">{a.assetTag}</span>
                </button>
              ))}
              {(searchQuery.data?.data.ips ?? []).map((ip) => (
                <button
                  key={ip.id}
                  type="button"
                  onClick={() => jump('/ipam')}
                  className="flex w-full items-center justify-between rounded-lg px-3 py-2 hover:bg-slate-900 text-left"
                >
                  <span className="inline-flex items-center gap-2">
                    <Network className="h-3.5 w-3.5 text-emerald-400" />
                    <span className="font-mono">{ip.ipAddress}</span>
                  </span>
                  <span className="text-slate-400">IPAM</span>
                </button>
              ))}
              {(searchQuery.data?.data.monitors ?? []).map((m) => (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => jump('/monitors')}
                  className="flex w-full items-center justify-between rounded-lg px-3 py-2 hover:bg-slate-900 text-left"
                >
                  <span className="inline-flex items-center gap-2">
                    <Activity className="h-3.5 w-3.5 text-amber-400" />
                    <span>{m.name}</span>
                  </span>
                  <span className="font-mono text-slate-400">{m.target}</span>
                </button>
              ))}
              {(searchQuery.data?.data.runbooks ?? []).map((rb) => (
                <button
                  key={rb.id}
                  type="button"
                  onClick={() => jump('/runbooks')}
                  className="flex w-full items-center justify-between rounded-lg px-3 py-2 hover:bg-slate-900 text-left"
                >
                  <span className="inline-flex items-center gap-2">
                    <BookOpen className="h-3.5 w-3.5 text-purple-400" />
                    <span>{rb.title}</span>
                  </span>
                  <span className="text-slate-400">{rb.category}</span>
                </button>
              ))}
              {(searchQuery.data?.data.documents ?? []).map((doc) => (
                <button
                  key={doc.id}
                  type="button"
                  onClick={() => jump(`/docs?slug=${encodeURIComponent(doc.slug)}`)}
                  className="flex w-full items-center justify-between rounded-lg px-3 py-2 hover:bg-slate-900 text-left"
                >
                  <span className="inline-flex items-center gap-2">
                    <BookOpen className="h-3.5 w-3.5 text-sky-400" />
                    <span>{doc.title}</span>
                  </span>
                  <span className="font-mono text-slate-400">{doc.docType}</span>
                </button>
              ))}
              {(searchQuery.data?.data.glossary ?? []).map((g) => (
                <button
                  key={g.id}
                  type="button"
                  onClick={() => jump('/glossary')}
                  className="flex w-full items-center justify-between gap-3 rounded-lg px-3 py-2 hover:bg-slate-900 text-left"
                >
                  <span className="inline-flex items-center gap-2 shrink-0">
                    <BookMarked className="h-3.5 w-3.5 text-amber-300" />
                    <span className="font-mono font-semibold">{g.term}</span>
                  </span>
                  <span className="text-slate-400 truncate">{g.definitionId}</span>
                </button>
              ))}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
