import type { ExtractedFeatures, JudgeTier } from '@housing-scout/shared';
import { describe, expect, it } from 'vitest';
import { hasPassedDeadline, selectDigestListings } from '../digest/send-digest.js';
import { type DigestListingItem, renderDailyDigestEmail } from '../email/daily-digest-email.js';

function makeCandidate(id: string, judgeTier: JudgeTier, judgeScore: number) {
  return { id, judgeTier, judgeScore };
}

const unknownField = { value: null, confidence: 'unknown' as const, quote: null };

function makeExtractedFeatures(overrides?: Partial<ExtractedFeatures>): ExtractedFeatures {
  return {
    unitOfferings: [
      {
        label: '1BR 60% AMI',
        bedrooms: { value: 1, confidence: 'high', quote: '1 Bedroom' },
        monthlyRent: { value: 1450, confidence: 'high', quote: '$1,450' },
        rentIsIncomeBased: { value: false, confidence: 'high', quote: '$1,450' },
        amiTiers: { value: [60], confidence: 'high', quote: '60% AMI' },
        minAnnualIncomeRequiredUsd: unknownField,
        maxAnnualIncomeCapUsd: unknownField,
      },
    ],
    utilitiesIncluded: {
      value: ['heat', 'hot_water'],
      confidence: 'high',
      quote: 'heat and hot water',
    },
    petsAllowed: unknownField,
    petNotes: unknownField,
    acType: unknownField,
    laundry: unknownField,
    hasParking: { value: true, confidence: 'high', quote: 'parking included' },
    accessibility: {
      hasElevator: { value: true, confidence: 'high', quote: 'elevator building' },
      isGroundFloor: unknownField,
      isUpperFloorWalkup: unknownField,
      stepFreeEntrance: { value: true, confidence: 'medium', quote: 'no stairs at front' },
      adaAccommodations: unknownField,
    },
    eligibility: {
      isIncomeRestricted: { value: true, confidence: 'high', quote: 'income restricted' },
      ageRestrictedMin: { value: 62, confidence: 'high', quote: '62+' },
      acceptsVouchers: { value: true, confidence: 'high', quote: 'Section 8 welcome' },
    },
    availability: {
      type: { value: 'lottery', confidence: 'high', quote: 'lottery' },
      availableDate: unknownField,
      applicationDeadline: { value: '2027-01-15', confidence: 'high', quote: 'Jan 15, 2027' },
    },
    contactPhone: { value: '516-555-0199', confidence: 'high', quote: '516-555-0199' },
    scamOrDuplicateRedFlags: [],
    ...overrides,
  };
}

describe('selectDigestListings (specs/07 §3.1)', () => {
  it('selects up to 5 strong matches and omits possible/weak when >= 5 strong exist', () => {
    const candidates = [
      makeCandidate('s1', 'strong', 95),
      makeCandidate('s2', 'strong', 90),
      makeCandidate('s3', 'strong', 85),
      makeCandidate('s4', 'strong', 80),
      makeCandidate('s5', 'strong', 78),
      makeCandidate('s6', 'strong', 75),
      makeCandidate('p1', 'possible', 74),
      makeCandidate('w1', 'weak', 40),
    ];
    const result = selectDigestListings(candidates);
    expect(result.selected.map((c) => c.id)).toEqual(['s1', 's2', 's3', 's4', 's5']);
    expect(result.strongCount).toBe(5);
    expect(result.possibleCount).toBe(0);
    // 1 strong overflow + 1 possible overflow (weak never counted)
    expect(result.remainingCount).toBe(2);
  });

  it('backfills 3 strong + 2 possible (capped at 5 total)', () => {
    const candidates = [
      makeCandidate('s1', 'strong', 88),
      makeCandidate('s2', 'strong', 82),
      makeCandidate('s3', 'strong', 76),
      makeCandidate('p1', 'possible', 72),
      makeCandidate('p2', 'possible', 68),
      makeCandidate('p3', 'possible', 62),
      makeCandidate('p4', 'possible', 55),
    ];
    const result = selectDigestListings(candidates);
    expect(result.selected.map((c) => c.id)).toEqual(['s1', 's2', 's3', 'p1', 'p2']);
    expect(result.strongCount).toBe(3);
    expect(result.possibleCount).toBe(2);
    expect(result.remainingCount).toBe(2);
  });

  it('backfills at most 3 possible when 1 strong exists (min(3, 5 - 1))', () => {
    const candidates = [
      makeCandidate('s1', 'strong', 80),
      makeCandidate('p1', 'possible', 72),
      makeCandidate('p2', 'possible', 68),
      makeCandidate('p3', 'possible', 62),
      makeCandidate('p4', 'possible', 55),
      makeCandidate('p5', 'possible', 50),
    ];
    const result = selectDigestListings(candidates);
    expect(result.selected.map((c) => c.id)).toEqual(['s1', 'p1', 'p2', 'p3']);
    expect(result.strongCount).toBe(1);
    expect(result.possibleCount).toBe(3);
    expect(result.remainingCount).toBe(2);
  });

  it('backfills at most 3 possible when 0 strong exist', () => {
    const candidates = [
      makeCandidate('p1', 'possible', 70),
      makeCandidate('p2', 'possible', 65),
      makeCandidate('p3', 'possible', 60),
      makeCandidate('p4', 'possible', 55),
      makeCandidate('p5', 'possible', 50),
    ];
    const result = selectDigestListings(candidates);
    expect(result.selected.map((c) => c.id)).toEqual(['p1', 'p2', 'p3']);
    expect(result.strongCount).toBe(0);
    expect(result.possibleCount).toBe(3);
    expect(result.remainingCount).toBe(2);
  });

  it('never selects weak matches', () => {
    const result = selectDigestListings([
      makeCandidate('w1', 'weak', 49),
      makeCandidate('w2', 'weak', 12),
    ]);
    expect(result.selected).toEqual([]);
    expect(result.strongCount).toBe(0);
    expect(result.possibleCount).toBe(0);
    expect(result.remainingCount).toBe(0);
  });
});

describe('hasPassedDeadline', () => {
  const tz = 'America/New_York';
  const deadline = new Date('2027-01-16T04:59:59.000Z'); // Jan 15, 11:59:59 PM EST

  it('uses the hunt timezone, not UTC, to decide when a deadline has passed', () => {
    const listing = { applicationDeadline: deadline, extractedFeatures: makeExtractedFeatures() };
    expect(hasPassedDeadline(listing, tz, new Date('2027-01-16T03:00:00.000Z'))).toBe(false);
    expect(hasPassedDeadline(listing, tz, new Date('2027-01-16T13:00:00.000Z'))).toBe(true);
  });

  it('ignores missing and unconfirmed deadlines', () => {
    const base = makeExtractedFeatures();
    const now = new Date('2027-06-01T13:00:00.000Z');
    const withDeadline = (applicationDeadline: typeof base.availability.applicationDeadline) => ({
      applicationDeadline: null,
      extractedFeatures: makeExtractedFeatures({
        availability: { ...base.availability, applicationDeadline },
      }),
    });
    expect(hasPassedDeadline(withDeadline(unknownField), tz, now)).toBe(false);
    expect(
      hasPassedDeadline(
        withDeadline({ value: '2027-01-15', confidence: 'low', quote: null }),
        tz,
        now,
      ),
    ).toBe(false);
    expect(
      hasPassedDeadline(
        withDeadline({ value: '2027-01-15', confidence: 'high', quote: 'Jan 15' }),
        tz,
        now,
      ),
    ).toBe(true);
  });
});

describe('renderDailyDigestEmail (react-email v6)', () => {
  const strongListing: DigestListingItem = {
    id: '01950000-0000-7000-8000-000000000010',
    title: 'Harbor View Senior Apartments',
    municipality: 'Bay Shore',
    state: 'NY',
    sourceLabel: 'Long Island Housing Partnership',
    url: 'https://www.lihp.org/project/harbor-view/',
    judgeScore: 88,
    judgeTier: 'strong',
    judgeSummary: 'Quiet elevator building close to downtown shops with heat included.',
    judgePros: ['Elevator and step-free entrance', 'Heat and hot water included'],
    judgeCons: ['Waitlist lottery takes several months'],
    verifyWithLandlord: ['Confirm if pets are permitted'],
    extractedFeatures: makeExtractedFeatures(),
    applicationDeadline: new Date('2027-01-16T04:59:59.000Z'),
    voteUrls: {
      interested: 'https://housingscout.app/api/email-actions/vote?token=tok-int',
      maybe: 'https://housingscout.app/api/email-actions/vote?token=tok-maybe',
      notAFit: 'https://housingscout.app/api/email-actions/vote?token=tok-no',
    },
  };

  const possibleListingWithRedFlag: DigestListingItem = {
    id: '01950000-0000-7000-8000-000000000011',
    title: 'Maple Street Rental',
    municipality: 'Patchogue',
    state: 'NY',
    sourceLabel: 'Manual Submission',
    url: 'http://insecure.example.com/listing',
    judgeScore: 62,
    judgeTier: 'possible',
    judgeSummary: 'Worth a closer look, but confirm fees and phone number directly.',
    judgePros: ['Ground floor entry'],
    judgeCons: ['Parking not confirmed'],
    verifyWithLandlord: ['Ask for official application link'],
    extractedFeatures: makeExtractedFeatures({
      contactPhone: { value: '631-555-0000', confidence: 'low', quote: null },
      availability: {
        type: { value: 'lottery', confidence: 'high', quote: 'lottery' },
        availableDate: unknownField,
        applicationDeadline: { value: '2027-07-15', confidence: 'low', quote: null },
      },
      scamOrDuplicateRedFlags: ['Requests wire transfer before touring'],
    }),
    applicationDeadline: null,
    voteUrls: {
      interested: 'https://housingscout.app/api/email-actions/vote?token=tok-int-2',
      maybe: 'https://housingscout.app/api/email-actions/vote?token=tok-maybe-2',
      notAFit: 'https://housingscout.app/api/email-actions/vote?token=tok-no-2',
    },
  };

  it('renders accessible HTML and plain text with deadlines, red flags, vote buttons, and overflow link', async () => {
    const rendered = await renderDailyDigestEmail({
      huntName: "Mom's Long Island Search",
      recipientName: 'Margaret Smith',
      huntTimezone: 'America/New_York',
      localDateLabel: 'Wednesday, Jan 6, 2027',
      feedUrl: 'https://housingscout.app/hunts/hunt-1',
      unsubscribeUrl: 'https://housingscout.app/api/email-actions/unsubscribe?token=unsub-1',
      canVote: true,
      remainingCount: 3,
      listings: [strongListing, possibleListingWithRedFlag],
    });

    expect(rendered.subject).toBe(
      "2 new homes for Mom's Long Island Search (Wednesday, Jan 6, 2027)",
    );
    expect(rendered.html).toContain('font-size:18px');
    expect(rendered.html).toContain('Strong Match — 88/100');
    expect(rendered.html).toContain('Possible Match — Worth a Closer Look (62/100)');
    expect(rendered.html).toContain('Friday, Jan 15, 2027 — Apply by 11:59 PM EST');
    expect(rendered.html).toContain('Possible Deadline — confirm with landlord');
    expect(rendered.html).toContain('Thursday, Jul 15, 2027 — Apply by 11:59 PM EDT');
    expect(rendered.html).toContain('Requests wire transfer before touring');
    expect(rendered.html).toContain('Confirm if pets are permitted');
    expect(rendered.html).toContain('tel:5165550199');
    // Unverified low-confidence phone MUST be hidden
    expect(rendered.html).not.toContain('631-555-0000');
    // Non-HTTPS URL MUST NOT be rendered as an anchor
    expect(rendered.html).not.toContain('http://insecure.example.com');
    // Vote links present for editors/owners
    expect(rendered.html).toContain('tok-int');
    expect(rendered.html).toContain('tok-maybe');
    expect(rendered.html).toContain('tok-no');
    // Overflow link & unsubscribe
    expect(rendered.html).toContain('Plus 3 more matches waiting in your feed.');
    expect(rendered.html).toContain('Pause daily emails');
    expect(rendered.html).toContain('unsub-1');
    // Never leaks income field
    expect(rendered.html).not.toContain('annualGrossIncomeUsd');
    // react-email plainText uppercases headings
    expect(rendered.text.toUpperCase()).toContain('HARBOR VIEW SENIOR APARTMENTS');
    expect(rendered.text).toContain('Pause daily emails');
  });

  it('omits voting buttons for viewer recipients', async () => {
    const rendered = await renderDailyDigestEmail({
      huntName: "Mom's Long Island Search",
      recipientName: 'Helper Viewer',
      huntTimezone: 'America/New_York',
      localDateLabel: 'Wednesday, Jan 6, 2027',
      feedUrl: 'https://housingscout.app/hunts/hunt-1',
      unsubscribeUrl: 'https://housingscout.app/api/email-actions/unsubscribe?token=unsub-viewer',
      canVote: false,
      remainingCount: 0,
      listings: [{ ...strongListing, voteUrls: undefined }],
    });

    expect(rendered.html).not.toContain('What do you think of this home?');
    expect(rendered.html).not.toContain('/api/email-actions/vote');
    expect(rendered.html).toContain('Pause daily emails');
  });
});
