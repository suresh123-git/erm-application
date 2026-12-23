import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createBrowserRouter, Navigate, Outlet, RouterProvider, useLocation } from 'react-router';
import { useState } from 'react';
import { ApiProblem } from '../api/problem';
import { AuthProvider, useAuth } from '../auth/AuthProvider';
import type { AppConfig } from '../auth/config';
import { HomePage } from '../pages/Home';
import { ComingSoon, NotFound } from '../pages/Placeholders';
import { AuthCallbackPage, SignedOutPage, SignInPage } from '../pages/SignIn';
import { PermissionProvider } from '../perm/permissions';
import { AppShell } from '../shell/AppShell';
import { ALL_NAV } from '../shell/nav';
import { ThemeProvider } from '../theme/theme';
import { ToastProvider } from '../ui/Misc';
import { Loading } from '../ui/States';

export function makeQueryClient() {
  return new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: 30_000,
        refetchOnWindowFocus: true,
        // The client already retries busy answers; don't retry refusals, missing records or validation errors.
        retry: (n, err) => n < 1 && !(err instanceof ApiProblem && err.status < 500),
      },
      mutations: { retry: false },
    },
  });
}

function RequireAuth() {
  const auth = useAuth();
  const loc = useLocation();
  if (auth.status === 'loading') return <Loading />;
  if (auth.status === 'signedOut') return <Navigate to={`/signin?returnTo=${encodeURIComponent(loc.pathname + loc.search)}`} replace />;
  return (
    <PermissionProvider>
      <Outlet />
    </PermissionProvider>
  );
}

export function routes(config: AppConfig) {
  return [
    { path: '/signin', element: <SignInPage config={config} /> },
    { path: '/auth/callback', element: <AuthCallbackPage /> },
    { path: '/signed-out', element: <SignedOutPage /> },
    {
      element: <RequireAuth />,
      children: [
        {
          element: <AppShell />,
          children: [
            { index: true, element: <HomePage /> },
            ...ALL_NAV.filter((n) => n.to !== '/').flatMap((n) => [
              { path: n.to, element: <ComingSoon /> },
              { path: `${n.to}/*`, element: <ComingSoon /> },
            ]),
            { path: '*', element: <NotFound /> },
          ],
        },
      ],
    },
  ];
}

export function App({ config }: { config: AppConfig }) {
  const [client] = useState(makeQueryClient);
  const [router] = useState(() => createBrowserRouter(routes(config)));
  return (
    <ThemeProvider>
      <QueryClientProvider client={client}>
        <AuthProvider config={config}>
          <ToastProvider>
            <RouterProvider router={router} />
          </ToastProvider>
        </AuthProvider>
      </QueryClientProvider>
    </ThemeProvider>
  );
}
