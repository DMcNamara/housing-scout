import {
  createRootRouteWithContext,
  createRoute,
  createRouter,
  Outlet,
  useNavigate,
} from '@tanstack/react-router';
import { AppShell } from './components/AppShell.js';
import type { AuthUser } from './lib/api.js';
import { AddListingPage } from './pages/AddListingPage.js';
import { HuntOpsPage } from './pages/HuntOpsPage.js';
import { HuntOverviewPage } from './pages/HuntOverviewPage.js';
import { HuntPreferencesPage } from './pages/HuntPreferencesPage.js';
import { HuntSetupWizardPage } from './pages/HuntSetupWizardPage.js';
import { HuntsListPage } from './pages/HuntsListPage.js';

export interface RouterContext {
  user: AuthUser;
  onSignOut: () => void;
}

const rootRoute = createRootRouteWithContext<RouterContext>()({
  component: function RootLayout() {
    const { user, onSignOut } = rootRoute.useRouteContext();
    return (
      <AppShell user={user} onSignOut={onSignOut}>
        <Outlet />
      </AppShell>
    );
  },
});

const indexRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/',
  component: HuntsListPage,
});

const newHuntRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/hunts/new',
  component: function NewHuntRouteComponent() {
    const navigate = useNavigate();
    return (
      <HuntSetupWizardPage
        onCreated={(huntId) => {
          void navigate({ to: '/hunts/$huntId/preferences', params: { huntId } });
        }}
      />
    );
  },
});

const huntOverviewRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/hunts/$huntId',
  component: function HuntOverviewRouteComponent() {
    const { huntId } = huntOverviewRoute.useParams();
    const { user } = rootRoute.useRouteContext();
    return <HuntOverviewPage huntId={huntId} currentUserId={user.id} />;
  },
});

const huntAddListingRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/hunts/$huntId/add',
  component: function AddListingRouteComponent() {
    const { huntId } = huntAddListingRoute.useParams();
    return <AddListingPage huntId={huntId} />;
  },
});

const huntPreferencesRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/hunts/$huntId/preferences',
  component: function HuntPreferencesRouteComponent() {
    const { huntId } = huntPreferencesRoute.useParams();
    const { user } = rootRoute.useRouteContext();
    return <HuntPreferencesPage huntId={huntId} currentUserId={user.id} />;
  },
});

const huntOpsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/hunts/$huntId/ops',
  component: function HuntOpsRouteComponent() {
    const { huntId } = huntOpsRoute.useParams();
    return <HuntOpsPage huntId={huntId} />;
  },
});

const routeTree = rootRoute.addChildren([
  indexRoute,
  newHuntRoute,
  huntOverviewRoute,
  huntAddListingRoute,
  huntPreferencesRoute,
  huntOpsRoute,
]);

export function createAppRouter(context: RouterContext) {
  return createRouter({
    routeTree,
    context,
  });
}

declare module '@tanstack/react-router' {
  interface Register {
    router: ReturnType<typeof createAppRouter>;
  }
}
