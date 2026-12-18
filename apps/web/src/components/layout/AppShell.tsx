import { useEffect, useState, type ReactNode } from 'react';
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import {
  Activity,
  Bell,
  BookMarked,
  BookOpen,
  Boxes,
  CalendarClock,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Cpu,
  DatabaseBackup,
  FileBarChart2,
  FileSearch,
  Flame,
  GitBranch,
  LayoutDashboard,
  LogOut,
  Menu,
  Network,
  Palette,
  Radar,
  ScrollText,
  Search,
  Settings,
  Shield,
  ShieldCheck,
} from 'lucide-react';
import { useQuery } from '@tanstack/react-query';
import { apiFetch } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { StatusBadge } from '../ui';
import { QuickSearchModal } from './QuickSearchModal';

const NAV_GROUPS = [
  {
    id: 'utama',
    label: 'Utama',
    items: [{ to: '/', label: 'Overview', icon: LayoutDashboard }],
  },
  {
    id: 'inventaris',
    label: 'Inventaris & Layanan',
    items: [
      { to: '/assets', label: 'Aset', icon: Boxes },
      { to: '/ipam', label: 'IPAM / Subnet', icon: Network },
      { to: '/services', label: 'Service Catalog', icon: GitBranch },
    ],
  },
  {
    id: 'monitoring',
    label: 'Monitoring & Insiden',
    items: [
      { to: '/monitors', label: 'Monitor', icon: Activity },
      { to: '/alerts', label: 'Alert', icon: Bell },
      { to: '/incidents', label: 'Insiden', icon: Flame },
      { to: '/backups', label: 'Backup', icon: DatabaseBackup },
      { to: '/platform', label: 'On-Call & Discovery', icon: Radar },
    ],
  },
  {
    id: 'operasi',
    label: 'Operasi & Keamanan',
    items: [
      { to: '/operations', label: 'Capacity & Changes', icon: Cpu },
      { to: '/maintenance', label: 'Maintenance', icon: CalendarClock },
      { to: '/firewall', label: 'Firewall', icon: Shield },
      { to: '/logs', label: 'Logs & Keamanan', icon: ScrollText },
    ],
  },
  {
    id: 'dokumentasi',
    label: 'Dokumentasi',
    items: [
      { to: '/docs', label: 'Docs', icon: BookOpen },
      { to: '/glossary', label: 'Glossary', icon: BookMarked },
      { to: '/runbooks', label: 'Runbook (Legacy)', icon: BookOpen },
    ],
  },
  {
    id: 'sistem',
    label: 'Tata Kelola & Sistem',
    items: [
      { to: '/reports', label: 'Laporan & Lisensi', icon: FileBarChart2 },
      { to: '/audit-logs', label: 'Audit Log', icon: FileSearch },
      { to: '/settings', label: 'Pengaturan', icon: Settings },
      { to: '/dev/components', label: 'UI Kit', icon: Palette },
    ],
  },
];

export function AppShell({ children }: { children?: ReactNode }) {
  const [collapsed, setCollapsed] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();

  const findActiveGroupId = (pathname: string) =>
    NAV_GROUPS.find((g) =>
      g.items.some((i) => (i.to === '/' ? pathname === '/' : pathname.startsWith(i.to))),
    )?.id;

  const [openGroups, setOpenGroups] = useState<Record<string, boolean>>(() => {
    const activeId = findActiveGroupId(location.pathname);
    return activeId ? { [activeId]: true } : {};
  });

  useEffect(() => {
    const activeId = findActiveGroupId(location.pathname);
    if (activeId) {
      setOpenGroups({ [activeId]: true });
    }
  }, [location.pathname]);

  const toggleGroup = (id: string) => {
    setOpenGroups((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  const oncallQuery = useQuery({
    queryKey: ['oncall', 'topbar'],
    queryFn: () =>
      apiFetch<{ data: Array<{ name: string; currentUserId: string | null }> }>(
        '/api/v1/oncall/schedules',
      ),
    staleTime: 60_000,
  });
  const activeOncall = (oncallQuery.data?.data ?? []).find((s) => s.currentUserId);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setSearchOpen((v) => !v);
      } else if (e.key === 'Escape') {
        setSearchOpen(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const handleLogout = async () => {
    await logout();
    navigate('/login');
  };

  return (
    <div className="flex min-h-screen bg-slate-950 text-slate-100">
      {mobileMenuOpen && (
        <div
          className="fixed inset-0 z-40 bg-black/60 md:hidden"
          onClick={() => setMobileMenuOpen(false)}
        />
      )}
      <aside
        className={`fixed inset-y-0 left-0 z-50 flex flex-col border-r border-slate-800/80 bg-slate-900/95 md:static md:bg-slate-900/50 transition-all duration-200 ${
          mobileMenuOpen ? 'translate-x-0' : '-translate-x-full md:translate-x-0'
        } ${collapsed ? 'md:w-16 w-60' : 'w-60'}`}
      >
        <div
          className={`flex h-14 items-center border-b border-slate-800/80 ${
            collapsed ? 'justify-center gap-1 px-2' : 'justify-between px-3'
          }`}
        >
          <div className="flex items-center gap-2 min-w-0">
            <ShieldCheck className={`${collapsed ? 'h-5 w-5' : 'h-6 w-6'} shrink-0 text-sky-400`} />
            {!collapsed && <span className="font-semibold tracking-tight text-sm truncate">InfraOps Hub</span>}
          </div>
          <button
            type="button"
            onClick={() => setCollapsed((c) => !c)}
            className="shrink-0 rounded-lg p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
            aria-label="Toggle sidebar"
          >
            {collapsed ? <ChevronRight className="h-4 w-4" /> : <ChevronLeft className="h-4 w-4" />}
          </button>
        </div>

        <nav className="flex-1 overflow-y-auto space-y-2 p-2">
          {NAV_GROUPS.map((group, idx) => {
            const isGroupOpen = collapsed || Boolean(openGroups[group.id]);
            return (
              <div
                key={group.id}
                className={`space-y-1 ${collapsed && idx > 0 ? 'border-t border-slate-800/60 pt-2' : ''}`}
              >
                {!collapsed && (
                  <button
                    type="button"
                    onClick={() => toggleGroup(group.id)}
                    className="flex w-full items-center justify-between px-2.5 py-1.5 text-[10px] font-semibold uppercase tracking-wider text-slate-400 hover:text-slate-200 rounded-md hover:bg-slate-800/40"
                  >
                    <span>{group.label}</span>
                    {isGroupOpen ? (
                      <ChevronDown className="h-3 w-3" />
                    ) : (
                      <ChevronRight className="h-3 w-3" />
                    )}
                  </button>
                )}
                {isGroupOpen &&
                  group.items.map(({ to, label, icon: Icon }) => (
                    <NavLink
                      key={to}
                      to={to}
                      end={to === '/'}
                      title={collapsed ? label : undefined}
                      onClick={() => setMobileMenuOpen(false)}
                      className={({ isActive }) =>
                        `flex items-center rounded-lg py-1.5 text-xs font-medium transition-colors ${
                          collapsed ? 'justify-center px-2' : 'gap-2.5 px-3'
                        } ${
                          isActive
                            ? 'bg-sky-500/15 text-sky-300 border border-sky-500/30'
                            : 'text-slate-400 hover:bg-slate-800/60 hover:text-slate-100 border border-transparent'
                        }`
                      }
                    >
                      <Icon className="h-4 w-4 shrink-0" />
                      {!collapsed && <span className="truncate">{label}</span>}
                    </NavLink>
                  ))}
              </div>
            );
          })}
        </nav>

        <div className="border-t border-slate-800/80 p-3">
          {!collapsed && user && (
            <div className="mb-2 flex items-center justify-between">
              <div className="truncate">
                <p className="text-xs font-medium text-slate-200 truncate">{user.name}</p>
                <p className="text-[11px] text-slate-400 truncate">{user.email}</p>
              </div>
              <StatusBadge status="info" label={user.role} />
            </div>
          )}
          <button
            type="button"
            onClick={handleLogout}
            className="flex w-full items-center justify-center gap-2 rounded-lg border border-slate-800 bg-slate-900 px-3 py-1.5 text-xs text-slate-300 hover:bg-slate-800"
          >
            <LogOut className="h-3.5 w-3.5" />
            {!collapsed && <span>Keluar</span>}
          </button>
        </div>
      </aside>

      <div className="flex flex-1 flex-col min-w-0">
        <header className="flex h-14 items-center justify-between gap-2 border-b border-slate-800/80 bg-slate-950/80 px-4 md:px-6 backdrop-blur-xs">
          <div className="flex items-center gap-2 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen((v) => !v)}
              className="rounded-lg border border-slate-800 p-1.5 text-slate-300 md:hidden"
              aria-label="Buka menu"
            >
              <Menu className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={() => setSearchOpen(true)}
              className="flex items-center gap-2 rounded-lg border border-slate-800 bg-slate-900/70 px-3 py-1.5 text-xs text-slate-400 hover:border-slate-700 hover:text-slate-200 w-44 sm:w-64 justify-between"
            >
            <span className="inline-flex items-center gap-2">
              <Search className="h-3.5 w-3.5" />
              <span>Cari aset, IP, monitor...</span>
            </span>
            <kbd className="hidden sm:inline rounded bg-slate-800 px-1.5 py-0.5 text-[10px] font-mono text-slate-400">
              Ctrl+K
            </kbd>
          </button>
          </div>

          <div className="flex items-center gap-3 text-xs text-slate-400">
            {activeOncall && (
              <NavLink
                to="/platform"
                className="hidden sm:inline-flex items-center gap-1.5 rounded-full border border-sky-500/30 bg-sky-500/10 px-2.5 py-0.5 text-[11px] text-sky-300 hover:bg-sky-500/20"
              >
                <span>On-Call: {activeOncall.name}</span>
              </NavLink>
            )}
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2 w-2 rounded-full bg-emerald-400" />
              <span>Sistem Aktif</span>
            </span>
          </div>
        </header>

        <main className="flex-1 p-4 md:p-6">{children ?? <Outlet />}</main>
      </div>
      <QuickSearchModal open={searchOpen} onClose={() => setSearchOpen(false)} />
    </div>
  );
}
