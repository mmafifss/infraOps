import { StrictMode, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AuthProvider, useAuth } from './lib/auth';
import { LoadingSkeleton, ToastProvider } from './components/ui';
import { AppShell } from './components/layout/AppShell';
import { LoginPage } from './pages/LoginPage';
import { DevComponentsPage } from './pages/DevComponentsPage';
import { SettingsPage } from './pages/SettingsPage';
import { AssetsPage } from './pages/AssetsPage';
import { IpamPage } from './pages/IpamPage';
import { OverviewPage } from './pages/OverviewPage';
import { MonitorsPage } from './pages/MonitorsPage';
import { AlertsPage } from './pages/AlertsPage';
import { BackupsPage } from './pages/BackupsPage';
import { FirewallPage } from './pages/FirewallPage';
import { IncidentsPage } from './pages/IncidentsPage';
import { LogsPage } from './pages/LogsPage';
import { MaintenancePage } from './pages/MaintenancePage';
import { OperationsHubPage } from './pages/OperationsHubPage';
import { PlatformOpsPage } from './pages/PlatformOpsPage';
import { PublicStatusPage } from './pages/PublicStatusPage';
import { ReportsPage } from './pages/ReportsPage';
import { RunbooksPage } from './pages/RunbooksPage';
import { ServicesPage } from './pages/ServicesPage';
import './index.css';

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
            <Routes>
              <Route path="/login" element={<LoginPage />} />
              <Route path="/status" element={<PublicStatusPage />} />
              <Route path="/dev/components" element={<div className="min-h-screen bg-slate-950 p-6 text-slate-100"><DevComponentsPage /></div>} />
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
                <Route path="runbooks" element={<RunbooksPage />} />
                <Route path="firewall" element={<FirewallPage />} />
                <Route path="logs" element={<LogsPage />} />
                <Route path="reports" element={<ReportsPage />} />
                <Route path="services" element={<ServicesPage />} />
                <Route path="operations" element={<OperationsHubPage />} />
                <Route path="platform" element={<PlatformOpsPage />} />
                <Route path="maintenance" element={<MaintenancePage />} />
                <Route path="settings" element={<SettingsPage />} />
              </Route>
              <Route path="*" element={<Navigate to="/" replace />} />
            </Routes>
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
