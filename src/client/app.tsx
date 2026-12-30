'use client';

import { useEffect } from 'react';
import { IntlProvider, useTranslations } from 'use-intl';
import { ThemeProvider } from '@/hooks/use-theme';
import { ThemedToaster } from '@/components/themed-toaster';
import {
  RouterProvider,
  matchAppRoute,
  usePathname,
  useRouter,
} from '@/lib/router';
import {
  getActiveLocale,
  getMessagesForLocale,
  type AppLocale,
} from '@/i18n/catalogues';

import { DashboardShell } from '@/app/(dashboard)/dashboard-shell';
import LoginPage from '@/app/(auth)/login/page';
import SignupPage from '@/app/(auth)/signup/page';
import ForgotPasswordPage from '@/app/(auth)/forgot-password/page';
import ResetPasswordPage from '@/app/(auth)/reset-password/page';
import JoinPage from '@/app/join/[token]/page';
import DashboardPage from '@/app/(dashboard)/dashboard/page';
import InboxPage from '@/app/(dashboard)/inbox/page';
import ContactsPage from '@/app/(dashboard)/contacts/page';
import PipelinesPage from '@/app/(dashboard)/pipelines/page';
import BroadcastsPage from '@/app/(dashboard)/broadcasts/page';
import NewBroadcastPage from '@/app/(dashboard)/broadcasts/new/page';
import BroadcastDetailPage from '@/app/(dashboard)/broadcasts/[id]/page';
import AutomationsPage from '@/app/(dashboard)/automations/page';
import NewAutomationPage from '@/app/(dashboard)/automations/new/page';
import EditAutomationPage from '@/app/(dashboard)/automations/[id]/edit/page';
import AutomationLogsPage from '@/app/(dashboard)/automations/[id]/logs/page';
import FlowsPage from '@/app/(dashboard)/flows/page';
import FlowDetailPage from '@/app/(dashboard)/flows/[id]/page';
import FlowRunsPage from '@/app/(dashboard)/flows/[id]/runs/page';
import AgentsPage from '@/app/(dashboard)/agents/page';
import NotificationsPage from '@/app/(dashboard)/notifications/page';
import SettingsPage from '@/app/(dashboard)/settings/page';

function RedirectToDashboard() {
  const router = useRouter();
  useEffect(() => {
    router.replace('/dashboard');
  }, [router]);
  return null;
}

function NotFoundView() {
  const router = useRouter();
  const t = useTranslations('Common');
  return (
    <div className="bg-background text-foreground flex min-h-screen flex-col items-center justify-center gap-4 px-4 text-center">
      <p className="text-muted-foreground text-sm font-medium">404</p>
      <h1 className="text-2xl font-semibold">Page not found</h1>
      <button
        type="button"
        onClick={() => router.push('/dashboard')}
        className="bg-primary text-primary-foreground rounded-md px-4 py-2 text-sm font-medium"
      >
        {t('back')}
      </button>
    </div>
  );
}

function renderDashboardRoute(pattern: string): React.ReactNode | null {
  switch (pattern) {
    case '/dashboard':
      return <DashboardPage />;
    case '/inbox':
      return <InboxPage />;
    case '/contacts':
      return <ContactsPage />;
    case '/pipelines':
      return <PipelinesPage />;
    case '/broadcasts':
      return <BroadcastsPage />;
    case '/broadcasts/new':
      return <NewBroadcastPage />;
    case '/broadcasts/:id':
      return <BroadcastDetailPage />;
    case '/automations':
      return <AutomationsPage />;
    case '/automations/new':
      return <NewAutomationPage />;
    case '/automations/:id/edit':
      return <EditAutomationPage />;
    case '/automations/:id/logs':
      return <AutomationLogsPage />;
    case '/flows':
      return <FlowsPage />;
    case '/flows/:id':
      return <FlowDetailPage />;
    case '/flows/:id/runs':
      return <FlowRunsPage />;
    case '/agents':
      return <AgentsPage />;
    case '/notifications':
      return <NotificationsPage />;
    case '/settings':
      return <SettingsPage />;
    default:
      return null;
  }
}

function RouteSwitch() {
  const pathname = usePathname();
  const matched = matchAppRoute(pathname);

  if (!matched) {
    return <NotFoundView />;
  }

  switch (matched.pattern) {
    case '/':
      return <RedirectToDashboard />;
    case '/login':
      return <LoginPage />;
    case '/signup':
      return <SignupPage />;
    case '/forgot-password':
      return <ForgotPasswordPage />;
    case '/reset-password':
      return <ResetPasswordPage />;
    case '/join/:token':
      return (
        <div className="bg-background flex min-h-screen items-center justify-center px-4">
          <JoinPage />
        </div>
      );
    default: {
      const page = renderDashboardRoute(matched.pattern);
      if (!page) return <NotFoundView />;
      return <DashboardShell>{page}</DashboardShell>;
    }
  }
}

export function App({ locale }: { locale?: AppLocale }) {
  const activeLocale = locale ?? getActiveLocale();
  const messages = getMessagesForLocale(activeLocale);

  return (
    <IntlProvider locale={activeLocale} messages={messages}>
      <ThemeProvider>
        <RouterProvider>
          <RouteSwitch />
          <ThemedToaster />
        </RouterProvider>
      </ThemeProvider>
    </IntlProvider>
  );
}
