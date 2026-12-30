// @vitest-environment jsdom
import type { HuntDetailResponse } from '@housing-scout/shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { HuntPreferencesPage } from '../pages/HuntPreferencesPage.js';

vi.mock('@tanstack/react-router', () => ({
  Link: ({ children, to, ...rest }: { children: ReactNode; to: string }) => (
    <a href={to} {...rest}>
      {children}
    </a>
  ),
}));

const huntId = '01950000-0000-7000-8000-000000000010';
const ownerUserId = 'user-owner';
const viewerUserId = 'user-viewer';

function makeDetail(role: 'owner' | 'viewer'): HuntDetailResponse {
  return {
    hunt: {
      id: huntId,
      ownerId: ownerUserId,
      name: "Mom's Long Island Search",
      role,
      structuredCriteria: {
        jurisdictions: [{ state: 'NY', countyOrBorough: 'Nassau' }],
        maxMonthlyRent: 1650,
        minBedrooms: 1,
        pets: { required: false },
        accessibility: {
          stepFreeEntranceRequired: true,
          elevatorOrGroundFloorRequired: true,
          adaBathroomRequired: false,
        },
        amenities: {
          laundry: 'in_building',
          parkingRequired: false,
          centralAcPreferred: true,
          nearTransitPreferred: true,
        },
        eligibility: {
          householdSize: 1,
          ageTier: '65_plus',
          ...(role === 'owner' ? { annualGrossIncomeUsd: 42000 } : {}),
          vouchers: [],
          includeWaitlistsAndLotteries: true,
        },
      },
      preferencesDoc: {
        narrativeSummary: 'Quiet elevator 1BR in Nassau County.',
        rules: [
          {
            ruleId: 'hard-elevator',
            category: 'hard_constraint',
            statement: 'Must have an elevator or ground-floor unit.',
            updatedAt: '2026-12-29T12:00:00.000Z',
          },
        ],
      },
      renderedPrompt: '## Renter Summary\nQuiet elevator 1BR in Nassau County.',
      timezone: 'America/New_York',
      digestTimeLocal: '08:00',
      lastDigestSentLocalDate: null,
      isActive: true,
      createdAt: '2026-12-29T12:00:00.000Z',
      updatedAt: '2026-12-29T12:00:00.000Z',
    },
    members: [
      {
        id: '01950000-0000-7000-8000-000000000101',
        userId: ownerUserId,
        name: 'Alice Owner',
        email: 'alice@example.com',
        role: 'owner',
        digestSubscribed: true,
        joinedAt: '2026-12-29T12:00:00.000Z',
      },
      {
        id: '01950000-0000-7000-8000-000000000102',
        userId: viewerUserId,
        name: 'Carol Viewer',
        email: 'carol@example.com',
        role: 'viewer',
        digestSubscribed: true,
        joinedAt: '2026-12-29T12:05:00.000Z',
      },
    ],
    ...(role === 'owner'
      ? {
          allowedEmails: [
            {
              id: '01950000-0000-7000-8000-000000000201',
              email: 'pending@example.com',
              role: 'editor' as const,
              digestSubscribed: true,
              invitedByUserId: ownerUserId,
              createdAt: '2026-12-29T12:10:00.000Z',
            },
          ],
        }
      : {}),
    sources: [],
  };
}

function renderWithQuery(node: ReactNode) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(<QueryClientProvider client={client}>{node}</QueryClientProvider>);
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('HuntPreferencesPage (owner editor, collaborator allowlist & viewer read-only)', () => {
  it('allows owner to add a rule, save preferences, invite collaborator, remove via dialog, and passes axe', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      const method = init?.method ?? 'GET';

      if (method === 'GET' && url.endsWith(`/api/hunts/${huntId}`)) {
        return new Response(JSON.stringify(makeDetail('owner')), { status: 200 });
      }
      if (method === 'PATCH' && url.endsWith(`/api/hunts/${huntId}/preferences`)) {
        const body = JSON.parse(String(init?.body ?? '{}'));
        return new Response(
          JSON.stringify({
            preferencesDoc: body,
            renderedPrompt: '## Renter Summary\nUpdated',
            updatedAt: '2026-12-29T13:00:00.000Z',
          }),
          { status: 200 },
        );
      }
      if (method === 'POST' && url.endsWith(`/api/hunts/${huntId}/members`)) {
        return new Response(
          JSON.stringify({
            status: 'allowlisted',
            allowedEmail: {
              id: '01950000-0000-7000-8000-000000000202',
              email: 'helper@gmail.com',
              role: 'editor',
              digestSubscribed: true,
              invitedByUserId: ownerUserId,
              createdAt: '2026-12-29T13:00:00.000Z',
            },
          }),
          { status: 201 },
        );
      }
      if (method === 'DELETE' && url.includes('/members/')) {
        return new Response(
          JSON.stringify({
            deleted: true,
            id: '01950000-0000-7000-8000-000000000201',
            kind: 'allowed_email',
          }),
          { status: 200 },
        );
      }
      return new Response('Not found', { status: 404 });
    });

    const { container } = renderWithQuery(
      <HuntPreferencesPage huntId={huntId} currentUserId={ownerUserId} />,
    );

    await waitFor(() => {
      expect(screen.getByText('Preferences & Collaborators')).toBeTruthy();
    });

    // Add and save rule
    fireEvent.change(screen.getByLabelText('Rule description'), {
      target: { value: 'Close to grocery store' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Add Rule' }));
    expect(screen.getByText('Close to grocery store')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Save Preferences' }));
    await waitFor(() => {
      expect(screen.getByText('Your preferences were saved.')).toBeTruthy();
    });

    // Add collaborator email
    fireEvent.change(screen.getByLabelText(/Google email address/i), {
      target: { value: 'helper@gmail.com' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Add Collaborator' }));
    await waitFor(() => {
      expect(screen.getByText(/Added helper@gmail.com to the sign-in allowlist/i)).toBeTruthy();
    });

    // Accessibility check
    const axeResults = await axe(container);
    expect(axeResults.violations).toHaveLength(0);

    // Confirm remove pending email via native dialog
    fireEvent.click(
      screen.getByRole('button', { name: 'Remove pending email pending@example.com' }),
    );
    await waitFor(() => {
      expect(screen.getByText('Remove collaborator?')).toBeTruthy();
    });
    fireEvent.click(screen.getByRole('button', { name: 'Yes, remove' }));

    await waitFor(() => {
      expect(screen.getByText('Removed pending@example.com.')).toBeTruthy();
    });

    expect(fetchMock).toHaveBeenCalled();
  });

  it('renders read-only preferences and self-service digest toggle for viewer and passes axe', async () => {
    const patchUrls: string[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      const method = init?.method ?? 'GET';

      if (method === 'GET' && url.endsWith(`/api/hunts/${huntId}`)) {
        return new Response(JSON.stringify(makeDetail('viewer')), { status: 200 });
      }
      if (method === 'PATCH' && url.includes('/members/')) {
        patchUrls.push(url);
        return new Response(
          JSON.stringify({
            kind: 'member',
            member: {
              ...makeDetail('viewer').members[1],
              digestSubscribed: false,
            },
          }),
          { status: 200 },
        );
      }
      return new Response('Not found', { status: 404 });
    });

    const { container } = renderWithQuery(
      <HuntPreferencesPage huntId={huntId} currentUserId={viewerUserId} />,
    );

    await waitFor(() => {
      expect(screen.getByText('Preferences & Collaborators')).toBeTruthy();
    });

    expect(screen.queryByRole('button', { name: 'Save Preferences' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Add Collaborator' })).toBeNull();
    expect(screen.queryByText('Pending Google Sign-In Allowlist')).toBeNull();

    const viewerCheckbox = document.getElementById(
      'digest-member-01950000-0000-7000-8000-000000000102',
    ) as HTMLInputElement;
    expect(viewerCheckbox).toBeTruthy();
    fireEvent.click(viewerCheckbox);

    await waitFor(() => {
      expect(patchUrls).toHaveLength(1);
    });
    expect(screen.getByText('Daily emails paused for carol@example.com.')).toBeTruthy();

    const axeResults = await axe(container);
    expect(axeResults.violations).toHaveLength(0);
  });
});
