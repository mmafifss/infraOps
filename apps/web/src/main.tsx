import { lazy, StrictMode, Suspense, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AuthProvider, useAuth } from './lib/auth';
import { LoadingSkeleton, ToastProvider } from './components/ui';
import { AppShell } from './components/layout/AppShell';
import { LoginPage } from './pages/LoginPage';
import { OverviewPage } from './pages/OverviewPage';
import './index.css';

const DevComponentsPage = lazy(() =>
  import('./pages/DevComponentsPage').then((m) => ({ default: m.DevComponentsPage })),
);
const SettingsPage = lazy(() =>
  import('./pages/SettingsPage').then((m) => ({ default: m.SettingsPage })),
);
const AssetsPage = lazy(() =>
  import('./pages/AssetsPage').then((m) => ({ default: m.AssetsPage })),
);
const IpamPage = lazy(() =>
  import('./pages/IpamPage').then((m) => ({ default: m.IpamPage })),
);
const MonitorsPage = lazy(() =>
  import('./pages/MonitorsPage').then((m) => ({ default: m.MonitorsPage })),
);
const AlertsPage = lazy(() =>
  import('./pages/AlertsPage').then((m) => ({ default: m.AlertsPage })),
);
const BackupsPage = lazy(() =>
  import('./pages/BackupsPage').then((m) => ({ default: m.BackupsPage })),
);
const FirewallPage = lazy(() =>
  import('./pages/FirewallPage').then((m) => ({ default: m.FirewallPage })),
);
const IncidentsPage = lazy(() =>
  import('./pages/IncidentsPage').then((m) => ({ default: m.IncidentsPage })),
);
const LogsPage = lazy(() =>
  import('./pages/LogsPage').then((m) => ({ default: m.LogsPage })),
);
const MaintenancePage = lazy(() =>
  import('./pages/MaintenancePage').then((m) => ({ default: m.MaintenancePage })),
);
const OperationsHubPage = lazy(() =>
  import('./pages/OperationsHubPage').then((m) => ({ default: m.OperationsHubPage })),
);
const PlatformOpsPage = lazy(() =>
  import('./pages/PlatformOpsPage').then((m) => ({ default: m.PlatformOpsPage })),
);
const PublicStatusPage = lazy(() =>
  import('./pages/PublicStatusPage').then((m) => ({ default: m.PublicStatusPage })),
);
const ReportsPage = lazy(() =>
  import('./pages/ReportsPage').then((m) => ({ default: m.ReportsPage })),
);
const RunbooksPage = lazy(() =>
  import('./pages/RunbooksPage').then((m) => ({ default: m.RunbooksPage })),
);
const ServicesPage = lazy(() =>
  import('./pages/ServicesPage').then((m) => ({ default: m.ServicesPage })),
);
const AuditLogsPage = lazy(() =>
  import('./pages/AuditLogsPage').then((m) => ({ default: m.AuditLogsPage })),
);
const DocsPage = lazy(() =>
  import('./pages/DocsPage').then((m) => ({ default: m.DocsPage })),
);
const GlossaryPage = lazy(() =>
  import('./pages/GlossaryPage').then((m) => ({ default: m.GlossaryPage })),
);

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 15_000,
      refetchOnWindowFocus: false,
    },
  },
});

function ProtectedRoute({ children }: { children: ReactNode }) {
  const { user, isLoading } = useAuth();
  if (isLoading) {
    return (
      <div className="min-h-screen bg-slate-950 p-8">
        <LoadingSkeleton rows={6} />
      </div>
    );
  }
  if (!user) {
    return <Navigate to="/login" replace />;
  }
  return <>{children}</>;
}

export function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <AuthProvider>
          <BrowserRouter>
            <Suspense
              fallback={
                <div className="min-h-screen bg-slate-950 p-8">
                  <LoadingSkeleton rows={6} />
                </div>
              }
            >
              <Routes>
                <Route path="/login" element={<LoginPage />} />
                <Route path="/status" element={<PublicStatusPage />} />
                <Route
                  path="/dev/components"
                  element={
                    <div className="min-h-screen bg-slate-950 p-6 text-slate-100">
                      <DevComponentsPage />
                    </div>
                  }
                />
                <Route
                  path="/"
                  element={
                    <ProtectedRoute>
                      <AppShell />
                    </ProtectedRoute>
                  }
                >
                  <Route index element={<OverviewPage />} />
                  <Route path="assets" element={<AssetsPage />} />
                  <Route path="ipam" element={<IpamPage />} />
                  <Route path="monitors" element={<MonitorsPage />} />
                  <Route path="alerts" element={<AlertsPage />} />
                  <Route path="backups" element={<BackupsPage />} />
                  <Route path="incidents" element={<IncidentsPage />} />
                  <Route path="docs" element={<DocsPage />} />
                  <Route path="glossary" element={<GlossaryPage />} />
                  <Route path="runbooks" element={<RunbooksPage />} />
                  <Route path="firewall" element={<FirewallPage />} />
                  <Route path="logs" element={<LogsPage />} />
                  <Route path="reports" element={<ReportsPage />} />
                  <Route path="services" element={<ServicesPage />} />
                  <Route path="operations" element={<OperationsHubPage />} />
                  <Route path="platform" element={<PlatformOpsPage />} />
                  <Route path="maintenance" element={<MaintenancePage />} />
                  <Route path="audit-logs" element={<AuditLogsPage />} />
                  <Route path="settings" element={<SettingsPage />} />
                </Route>
                <Route path="*" element={<Navigate to="/" replace />} />
              </Routes>
            </Suspense>
          </BrowserRouter>
        </AuthProvider>
      </ToastProvider>
    </QueryClientProvider>
  );
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
