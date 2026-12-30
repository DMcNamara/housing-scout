// @vitest-environment jsdom
import type { HuntDetailResponse, PreviewPreferencesResponse } from '@housing-scout/shared';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { HuntSetupWizardPage } from '../pages/HuntSetupWizardPage.js';

const mockPreview: PreviewPreferencesResponse = {
  preferencesDoc: {
    narrativeSummary: '70-year-old renter looking for a quiet, step-free 1BR in Nassau County.',
    rules: [
      {
        ruleId: 'hard-elevator',
        category: 'hard_constraint',
        statement: 'Must have an elevator or ground-floor unit.',
        updatedAt: '2026-12-29T12:00:00.000Z',
      },
      {
        ruleId: 'pref-heat',
        category: 'strong_preference',
        statement: 'Heat and hot water included in rent.',
        updatedAt: '2026-12-29T12:00:00.000Z',
      },
    ],
  },
  renderedPrompt: '## Renter Summary\n70-year-old renter...',
};

const mockCreated: HuntDetailResponse = {
  hunt: {
    id: '01950000-0000-7000-8000-000000000001',
    ownerId: 'user-owner',
    name: "Mom's Long Island Search",
    role: 'owner',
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
        annualGrossIncomeUsd: 42000,
        vouchers: [],
        includeWaitlistsAndLotteries: true,
      },
    },
    preferencesDoc: mockPreview.preferencesDoc,
    renderedPrompt: mockPreview.renderedPrompt,
    timezone: 'America/New_York',
    digestTimeLocal: '08:00',
    lastDigestSentLocalDate: null,
    isActive: true,
    createdAt: '2026-12-29T12:00:00.000Z',
    updatedAt: '2026-12-29T12:00:00.000Z',
  },
  members: [],
  allowedEmails: [],
  sources: [],
};

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('HuntSetupWizardPage (3-step wizard & senior accessibility)', () => {
  it('completes Step 1 -> Step 2 -> Step 3 -> Create, preserves state on Back, and passes axe on every step', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('/api/hunts/preview-preferences')) {
        return new Response(JSON.stringify(mockPreview), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.endsWith('/api/hunts')) {
        return new Response(JSON.stringify(mockCreated), {
          status: 201,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response('Not found', { status: 404 });
    });

    const onCreated = vi.fn();
    const { container } = render(<HuntSetupWizardPage onCreated={onCreated} />);

    // Step 1 checks
    expect(screen.getByText('Step 1 of 3')).toBeTruthy();
    expect(
      screen.getByText('Private — checked on our server only, never shared with AI'),
    ).toBeTruthy();

    const step1Axe = await axe(container);
    expect(step1Axe.violations).toHaveLength(0);

    fireEvent.change(screen.getByLabelText(/Name this housing search/i), {
      target: { value: "Mom's Long Island Search" },
    });
    fireEvent.change(screen.getByLabelText(/What is the most you want to pay per month/i), {
      target: { value: '1650' },
    });
    fireEvent.change(screen.getByLabelText(/Annual household pre-tax income/i), {
      target: { value: '42000' },
    });

    fireEvent.click(screen.getByRole('button', { name: 'Save & Continue' }));

    // Step 2 checks
    await waitFor(() => {
      expect(screen.getByText('Step 2 of 3')).toBeTruthy();
    });
    expect(
      screen.getByText(
        'Tip: On a phone or tablet, tap the microphone icon on your keyboard to dictate.',
      ),
    ).toBeTruthy();

    const step2Axe = await axe(container);
    expect(step2Axe.violations).toHaveLength(0);

    fireEvent.change(screen.getByLabelText(/Tell us what makes an apartment feel like home/i), {
      target: { value: 'Quiet street with heat included.' },
    });

    // Back preserves Step 1 name & income
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    await waitFor(() => {
      expect(screen.getByText('Step 1 of 3')).toBeTruthy();
    });
    expect((screen.getByLabelText(/Name this housing search/i) as HTMLInputElement).value).toBe(
      "Mom's Long Island Search",
    );
    expect(
      (screen.getByLabelText(/Annual household pre-tax income/i) as HTMLInputElement).value,
    ).toBe('42000');

    // Return to Step 2 and generate preferences
    fireEvent.click(screen.getByRole('button', { name: 'Save & Continue' }));
    await waitFor(() => {
      expect(screen.getByText('Step 2 of 3')).toBeTruthy();
    });
    expect(
      (
        screen.getByLabelText(
          /Tell us what makes an apartment feel like home/i,
        ) as HTMLTextAreaElement
      ).value,
    ).toBe('Quiet street with heat included.');

    fireEvent.click(screen.getByRole('button', { name: 'Generate My Preferences' }));

    // Step 3 checks
    await waitFor(() => {
      expect(screen.getByText('Step 3 of 3')).toBeTruthy();
    });
    expect(screen.getByText('Must have an elevator or ground-floor unit.')).toBeTruthy();
    expect(screen.getByText('2 of 40 rules used')).toBeTruthy();

    const step3Axe = await axe(container);
    expect(step3Axe.violations).toHaveLength(0);

    fireEvent.click(screen.getByRole('button', { name: 'Create Housing Search' }));

    await waitFor(() => {
      expect(onCreated).toHaveBeenCalledWith(mockCreated.hunt.id);
    });
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });
});
