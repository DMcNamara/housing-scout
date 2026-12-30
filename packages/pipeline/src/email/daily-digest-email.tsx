import {
  type ExtractedFeatures,
  type ExtractionConfidence,
  formatLocalDeadline,
  getLocalDateString,
  isValidCalendarDate,
  type JudgeTier,
} from '@housing-scout/shared';
import {
  Body,
  Button,
  Container,
  Head,
  Heading,
  Hr,
  Html,
  Link,
  Preview,
  pixelBasedPreset,
  render,
  Section,
  Tailwind,
  Text,
} from 'react-email';

export interface DigestListingVoteUrls {
  interested: string;
  maybe: string;
  notAFit: string;
}

export interface DigestListingItem {
  id: string;
  title: string;
  municipality: string | null;
  state: string | null;
  sourceLabel: string;
  url: string | null;
  judgeScore: number;
  judgeTier: JudgeTier;
  judgeSummary: string;
  judgePros: string[];
  judgeCons: string[];
  verifyWithLandlord: string[];
  extractedFeatures: ExtractedFeatures;
  applicationDeadline: Date | string | null;
  voteUrls?: DigestListingVoteUrls;
}

export interface DailyDigestEmailProps {
  huntName: string;
  recipientName: string;
  huntTimezone: string;
  localDateLabel: string;
  feedUrl: string;
  unsubscribeUrl: string;
  canVote: boolean;
  remainingCount: number;
  listings: DigestListingItem[];
}

export interface RenderedDailyDigestEmail {
  subject: string;
  html: string;
  text: string;
}

/**
 * Returns a value only when Stage 1 was confident and its quote was verified in the listing.
 * `low` and `unknown` values are never displayed as confirmed facts.
 */
function confirmed<T>(field: { value: T | null; confidence: ExtractionConfidence }): T | null {
  return field.confidence === 'high' || field.confidence === 'medium' ? field.value : null;
}

function isSafeHttpsUrl(rawUrl: string | null): rawUrl is string {
  if (!rawUrl) return false;
  try {
    return new URL(rawUrl).protocol === 'https:';
  } catch {
    return false;
  }
}

function sanitizePhoneHref(rawPhone: string): string | null {
  const cleaned = rawPhone.replace(/[^\d+]/g, '');
  return cleaned.length >= 7 ? `tel:${cleaned}` : null;
}

function formatRentFact(features: ExtractedFeatures): string {
  const offerings = features.unitOfferings;
  if (offerings.length === 0) return 'Ask landlord';
  if (offerings.some((o) => confirmed(o.rentIsIncomeBased) === true)) {
    return '30% of Income (Income-Based)';
  }
  const rents = offerings
    .map((o) => confirmed(o.monthlyRent))
    .filter((v): v is number => v !== null && Number.isFinite(v));
  if (rents.length === 0) return 'Ask landlord';
  const min = Math.min(...rents);
  const max = Math.max(...rents);
  if (min === max) return `$${min.toLocaleString('en-US')}/month`;
  return `$${min.toLocaleString('en-US')}–$${max.toLocaleString('en-US')}/month`;
}

function formatBedroomsFact(features: ExtractedFeatures): string {
  const beds = features.unitOfferings
    .map((o) => confirmed(o.bedrooms))
    .filter((v): v is number => v !== null && Number.isFinite(v));
  if (beds.length === 0) return 'Ask landlord';
  const unique = [...new Set(beds)].sort((a, b) => a - b);
  return unique.map((b) => (b === 0 ? 'Studio' : `${b} BR`)).join(', ');
}

function formatAccessibilityFact(features: ExtractedFeatures): string {
  const a = features.accessibility;
  const parts: string[] = [];
  if (confirmed(a.hasElevator) === true) parts.push('Elevator');
  if (confirmed(a.isGroundFloor) === true) parts.push('Ground floor');
  if (confirmed(a.stepFreeEntrance) === true) parts.push('Step-free entrance');
  if (confirmed(a.isUpperFloorWalkup) === true && confirmed(a.hasElevator) !== true) {
    parts.push('Upper-floor walk-up (stairs)');
  }
  return parts.length > 0 ? parts.join(' · ') : 'Confirm stairs/elevator';
}

function formatUtilitiesFact(features: ExtractedFeatures): string {
  const u = confirmed(features.utilitiesIncluded);
  if (!u || u.length === 0) return 'Confirm with landlord';
  if (u.includes('all')) return 'All utilities included';
  if (u.includes('none')) return 'Tenant pays utilities';
  return u
    .map((item) => item.replace(/_/g, ' '))
    .map((s) => s.charAt(0).toUpperCase() + s.slice(1))
    .join(', ');
}

function formatParkingFact(features: ExtractedFeatures): string {
  const hasParking = confirmed(features.hasParking);
  if (hasParking === true) return 'Parking available';
  if (hasParking === false) return 'No parking listed';
  return 'Confirm with landlord';
}

function formatProgramFact(features: ExtractedFeatures): string {
  const e = features.eligibility;
  const parts: string[] = [];
  const minAge = confirmed(e.ageRestrictedMin);
  if (minAge !== null) parts.push(`${minAge}+ community`);
  if (confirmed(e.isIncomeRestricted) === true) parts.push('Income-restricted affordable');
  if (confirmed(e.acceptsVouchers) === true) parts.push('Vouchers welcome');
  return parts.length > 0 ? parts.join(' · ') : 'Confirm program details';
}

function getDeadlineInfo(
  listing: DigestListingItem,
  huntTimezone: string,
): { label: string; isPossible: boolean } | null {
  const extractedDeadline = listing.extractedFeatures.availability.applicationDeadline;
  const confirmedDate =
    (listing.applicationDeadline
      ? getLocalDateString(listing.applicationDeadline, huntTimezone)
      : null) ?? confirmed(extractedDeadline);
  const candidate = confirmedDate ?? extractedDeadline.value;
  if (!candidate || !isValidCalendarDate(candidate)) {
    return null;
  }
  const formatted = formatLocalDeadline(candidate, huntTimezone);
  if (confirmedDate) {
    return { label: `Lottery Deadline: ${formatted}`, isPossible: false };
  }
  return {
    label: `Possible Deadline — confirm with landlord: ${formatted}`,
    isPossible: true,
  };
}

function tierBadge(tier: JudgeTier, score: number) {
  if (tier === 'strong') {
    return {
      text: `Strong Match — ${score}/100`,
      bg: '#ecfdf5',
      border: '#065f46',
      color: '#064e3b',
    };
  }
  return {
    text: `Possible Match — Worth a Closer Look (${score}/100)`,
    bg: '#fffbeb',
    border: '#92400e',
    color: '#78350f',
  };
}

export function buildDigestSubject(
  huntName: string,
  count: number,
  localDateLabel: string,
): string {
  const matchWord = count === 1 ? 'home' : 'homes';
  return `${count} new ${matchWord} for ${huntName} (${localDateLabel})`;
}

export function DailyDigestEmail({
  huntName,
  recipientName,
  huntTimezone,
  localDateLabel,
  feedUrl,
  unsubscribeUrl,
  canVote,
  remainingCount,
  listings,
}: DailyDigestEmailProps) {
  const firstName = recipientName.trim().split(/\s+/)[0] || 'there';
  const matchWord = listings.length === 1 ? 'new home match' : 'new home matches';
  const previewText = `${listings.length} ${matchWord} for ${huntName} — ${localDateLabel}`;

  return (
    <Html lang="en">
      <Head />
      <Preview>{previewText}</Preview>
      <Tailwind config={{ presets: [pixelBasedPreset] }}>
        <Body
          className="bg-stone-100 text-stone-950"
          style={{
            margin: 0,
            padding: '24px 12px',
            backgroundColor: '#f5f5f4',
            fontFamily: 'system-ui, -apple-system, Segoe UI, Roboto, Helvetica, Arial, sans-serif',
            fontSize: '18px',
            lineHeight: '28px',
            color: '#111827',
          }}
        >
          <Container
            className="mx-auto max-w-[640px]"
            style={{
              maxWidth: '640px',
              margin: '0 auto',
              backgroundColor: '#ffffff',
              borderRadius: '12px',
              border: '2px solid #d6d3d1',
              padding: '24px',
            }}
          >
            <Section style={{ marginBottom: '20px' }}>
              <Text
                style={{
                  margin: '0 0 6px 0',
                  fontSize: '16px',
                  lineHeight: '24px',
                  fontWeight: 700,
                  color: '#1e3a8a',
                  letterSpacing: '0.02em',
                }}
              >
                HOUSING SCOUT · DAILY DIGEST
              </Text>
              <Heading
                as="h1"
                style={{
                  margin: '0 0 8px 0',
                  fontSize: '28px',
                  lineHeight: '36px',
                  fontWeight: 800,
                  color: '#111827',
                }}
              >
                {huntName}
              </Heading>
              <Text
                style={{
                  margin: 0,
                  fontSize: '18px',
                  lineHeight: '28px',
                  color: '#1f2937',
                }}
              >
                {`Hi ${firstName}, here ${listings.length === 1 ? 'is' : 'are'} ${listings.length} ${matchWord} for ${localDateLabel}.`}
              </Text>
            </Section>

            {listings.map((listing) => {
              const badge = tierBadge(listing.judgeTier, listing.judgeScore);
              const deadline = getDeadlineInfo(listing, huntTimezone);
              const redFlags = listing.extractedFeatures.scamOrDuplicateRedFlags;
              const phoneValue = confirmed(listing.extractedFeatures.contactPhone);
              const phoneHref = phoneValue ? sanitizePhoneHref(phoneValue) : null;
              const location = [listing.municipality, listing.state].filter(Boolean).join(', ');
              const safeUrl = isSafeHttpsUrl(listing.url) ? listing.url : null;

              return (
                <Section
                  key={listing.id}
                  style={{
                    border: '2px solid #d6d3d1',
                    borderRadius: '10px',
                    padding: '20px',
                    marginBottom: '20px',
                    backgroundColor: '#ffffff',
                  }}
                >
                  <table
                    role="presentation"
                    width="100%"
                    cellPadding={0}
                    cellSpacing={0}
                    style={{ marginBottom: '12px' }}
                  >
                    <tbody>
                      <tr>
                        <td>
                          <span
                            style={{
                              display: 'inline-block',
                              padding: '6px 12px',
                              borderRadius: '6px',
                              border: `2px solid ${badge.border}`,
                              backgroundColor: badge.bg,
                              color: badge.color,
                              fontSize: '16px',
                              lineHeight: '22px',
                              fontWeight: 700,
                            }}
                          >
                            {badge.text}
                          </span>
                        </td>
                      </tr>
                    </tbody>
                  </table>

                  <Heading
                    as="h2"
                    style={{
                      margin: '0 0 6px 0',
                      fontSize: '22px',
                      lineHeight: '30px',
                      fontWeight: 800,
                      color: '#111827',
                    }}
                  >
                    {listing.title}
                  </Heading>

                  <Text
                    style={{
                      margin: '0 0 14px 0',
                      fontSize: '18px',
                      lineHeight: '26px',
                      color: '#1f2937',
                    }}
                  >
                    {location ? `${location} · ` : ''}
                    {listing.sourceLabel}
                  </Text>

                  {deadline && (
                    <Section
                      style={{
                        backgroundColor: '#fffbeb',
                        border: '2px solid #92400e',
                        borderRadius: '8px',
                        padding: '12px 14px',
                        marginBottom: '14px',
                      }}
                    >
                      <Text
                        style={{
                          margin: 0,
                          fontSize: '18px',
                          lineHeight: '26px',
                          fontWeight: 700,
                          color: '#78350f',
                        }}
                      >
                        {deadline.label}
                      </Text>
                    </Section>
                  )}

                  {redFlags.length > 0 && (
                    <Section
                      style={{
                        backgroundColor: '#fef2f2',
                        border: '2px solid #991b1b',
                        borderRadius: '8px',
                        padding: '12px 14px',
                        marginBottom: '14px',
                      }}
                    >
                      <Text
                        style={{
                          margin: '0 0 4px 0',
                          fontSize: '18px',
                          lineHeight: '26px',
                          fontWeight: 800,
                          color: '#7f1d1d',
                        }}
                      >
                        Warning — Please Be Careful:
                      </Text>
                      {redFlags.map((flag) => (
                        <Text
                          key={`${listing.id}-flag-${flag}`}
                          style={{
                            margin: '4px 0 0 0',
                            fontSize: '18px',
                            lineHeight: '26px',
                            color: '#7f1d1d',
                          }}
                        >
                          • {flag}
                        </Text>
                      ))}
                    </Section>
                  )}

                  <Text
                    style={{
                      margin: '0 0 14px 0',
                      fontSize: '18px',
                      lineHeight: '28px',
                      color: '#111827',
                    }}
                  >
                    {listing.judgeSummary}
                  </Text>

                  <table
                    role="presentation"
                    width="100%"
                    cellPadding={6}
                    cellSpacing={0}
                    style={{
                      backgroundColor: '#f5f5f4',
                      borderRadius: '8px',
                      marginBottom: '14px',
                      fontSize: '18px',
                      lineHeight: '26px',
                      color: '#111827',
                    }}
                  >
                    <tbody>
                      <tr>
                        <td style={{ fontWeight: 700, width: '40%', verticalAlign: 'top' }}>
                          Rent
                        </td>
                        <td>{formatRentFact(listing.extractedFeatures)}</td>
                      </tr>
                      <tr>
                        <td style={{ fontWeight: 700, verticalAlign: 'top' }}>Bedrooms</td>
                        <td>{formatBedroomsFact(listing.extractedFeatures)}</td>
                      </tr>
                      <tr>
                        <td style={{ fontWeight: 700, verticalAlign: 'top' }}>Stairs / Elevator</td>
                        <td>{formatAccessibilityFact(listing.extractedFeatures)}</td>
                      </tr>
                      <tr>
                        <td style={{ fontWeight: 700, verticalAlign: 'top' }}>Utilities</td>
                        <td>{formatUtilitiesFact(listing.extractedFeatures)}</td>
                      </tr>
                      <tr>
                        <td style={{ fontWeight: 700, verticalAlign: 'top' }}>Parking</td>
                        <td>{formatParkingFact(listing.extractedFeatures)}</td>
                      </tr>
                      <tr>
                        <td style={{ fontWeight: 700, verticalAlign: 'top' }}>Program</td>
                        <td>{formatProgramFact(listing.extractedFeatures)}</td>
                      </tr>
                    </tbody>
                  </table>

                  {listing.judgePros.length > 0 && (
                    <Section style={{ marginBottom: '12px' }}>
                      <Text
                        style={{
                          margin: '0 0 4px 0',
                          fontSize: '18px',
                          lineHeight: '26px',
                          fontWeight: 700,
                          color: '#064e3b',
                        }}
                      >
                        Why It Fits:
                      </Text>
                      {listing.judgePros.map((pro) => (
                        <Text
                          key={`${listing.id}-pro-${pro}`}
                          style={{
                            margin: '2px 0',
                            fontSize: '18px',
                            lineHeight: '26px',
                            color: '#111827',
                          }}
                        >
                          • {pro}
                        </Text>
                      ))}
                    </Section>
                  )}

                  {listing.judgeCons.length > 0 && (
                    <Section style={{ marginBottom: '12px' }}>
                      <Text
                        style={{
                          margin: '0 0 4px 0',
                          fontSize: '18px',
                          lineHeight: '26px',
                          fontWeight: 700,
                          color: '#78350f',
                        }}
                      >
                        Watch Out For:
                      </Text>
                      {listing.judgeCons.map((con) => (
                        <Text
                          key={`${listing.id}-con-${con}`}
                          style={{
                            margin: '2px 0',
                            fontSize: '18px',
                            lineHeight: '26px',
                            color: '#111827',
                          }}
                        >
                          • {con}
                        </Text>
                      ))}
                    </Section>
                  )}

                  {listing.verifyWithLandlord.length > 0 && (
                    <Section
                      style={{
                        backgroundColor: '#eff6ff',
                        border: '1px solid #1e3a8a',
                        borderRadius: '8px',
                        padding: '12px 14px',
                        marginBottom: '14px',
                      }}
                    >
                      <Text
                        style={{
                          margin: '0 0 4px 0',
                          fontSize: '18px',
                          lineHeight: '26px',
                          fontWeight: 700,
                          color: '#1e3a8a',
                        }}
                      >
                        Questions to Ask the Landlord:
                      </Text>
                      {listing.verifyWithLandlord.map((q) => (
                        <Text
                          key={`${listing.id}-q-${q}`}
                          style={{
                            margin: '2px 0',
                            fontSize: '18px',
                            lineHeight: '26px',
                            color: '#111827',
                          }}
                        >
                          ☐ {q}
                        </Text>
                      ))}
                    </Section>
                  )}

                  {(safeUrl || (phoneValue && phoneHref)) && (
                    <Section style={{ marginBottom: '14px' }}>
                      {safeUrl && (
                        <Text style={{ margin: '0 0 6px 0', fontSize: '18px', lineHeight: '28px' }}>
                          <Link
                            href={safeUrl}
                            style={{
                              fontSize: '18px',
                              lineHeight: '28px',
                              fontWeight: 700,
                              color: '#1e3a8a',
                              textDecoration: 'underline',
                            }}
                          >
                            Open Original Listing
                          </Link>
                        </Text>
                      )}
                      {phoneValue && phoneHref && (
                        <Text style={{ margin: 0, fontSize: '18px', lineHeight: '28px' }}>
                          <Link
                            href={phoneHref}
                            style={{
                              fontSize: '18px',
                              lineHeight: '28px',
                              fontWeight: 700,
                              color: '#1e3a8a',
                              textDecoration: 'underline',
                            }}
                          >
                            {`Call ${phoneValue}`}
                          </Link>
                        </Text>
                      )}
                    </Section>
                  )}

                  {canVote && listing.voteUrls && (
                    <Section style={{ marginTop: '8px' }}>
                      <Text
                        style={{
                          margin: '0 0 10px 0',
                          fontSize: '18px',
                          lineHeight: '26px',
                          fontWeight: 700,
                          color: '#111827',
                        }}
                      >
                        What do you think of this home? (No login needed)
                      </Text>
                      <table role="presentation" width="100%" cellPadding={0} cellSpacing={0}>
                        <tbody>
                          <tr>
                            <td style={{ paddingBottom: '10px' }}>
                              <Button
                                href={listing.voteUrls.interested}
                                style={{
                                  display: 'block',
                                  width: '100%',
                                  boxSizing: 'border-box',
                                  textAlign: 'center',
                                  backgroundColor: '#065f46',
                                  color: '#ffffff',
                                  fontSize: '18px',
                                  lineHeight: '24px',
                                  fontWeight: 700,
                                  padding: '14px 20px',
                                  borderRadius: '8px',
                                  textDecoration: 'none',
                                }}
                              >
                                Interested
                              </Button>
                            </td>
                          </tr>
                          <tr>
                            <td style={{ paddingBottom: '10px' }}>
                              <Button
                                href={listing.voteUrls.maybe}
                                style={{
                                  display: 'block',
                                  width: '100%',
                                  boxSizing: 'border-box',
                                  textAlign: 'center',
                                  backgroundColor: '#92400e',
                                  color: '#ffffff',
                                  fontSize: '18px',
                                  lineHeight: '24px',
                                  fontWeight: 700,
                                  padding: '14px 20px',
                                  borderRadius: '8px',
                                  textDecoration: 'none',
                                }}
                              >
                                Maybe
                              </Button>
                            </td>
                          </tr>
                          <tr>
                            <td>
                              <Button
                                href={listing.voteUrls.notAFit}
                                style={{
                                  display: 'block',
                                  width: '100%',
                                  boxSizing: 'border-box',
                                  textAlign: 'center',
                                  backgroundColor: '#374151',
                                  color: '#ffffff',
                                  fontSize: '18px',
                                  lineHeight: '24px',
                                  fontWeight: 700,
                                  padding: '14px 20px',
                                  borderRadius: '8px',
                                  textDecoration: 'none',
                                }}
                              >
                                Not a Fit
                              </Button>
                            </td>
                          </tr>
                        </tbody>
                      </table>
                    </Section>
                  )}
                </Section>
              );
            })}

            {remainingCount > 0 && (
              <Section
                style={{
                  backgroundColor: '#eff6ff',
                  border: '2px solid #1e3a8a',
                  borderRadius: '8px',
                  padding: '16px',
                  marginBottom: '20px',
                  textAlign: 'center',
                }}
              >
                <Text
                  style={{
                    margin: '0 0 8px 0',
                    fontSize: '18px',
                    lineHeight: '28px',
                    fontWeight: 700,
                    color: '#111827',
                  }}
                >
                  {`Plus ${remainingCount} more ${remainingCount === 1 ? 'match' : 'matches'} waiting in your feed.`}
                </Text>
                <Link
                  href={feedUrl}
                  style={{
                    fontSize: '18px',
                    lineHeight: '28px',
                    fontWeight: 700,
                    color: '#1e3a8a',
                    textDecoration: 'underline',
                  }}
                >
                  View all matches in Housing Scout
                </Link>
              </Section>
            )}

            <Hr style={{ borderColor: '#d6d3d1', margin: '24px 0 16px 0' }} />

            <Section>
              <Text
                style={{
                  margin: '0 0 10px 0',
                  fontSize: '18px',
                  lineHeight: '28px',
                  color: '#1f2937',
                }}
              >
                <Link
                  href={feedUrl}
                  style={{ color: '#1e3a8a', fontWeight: 700, textDecoration: 'underline' }}
                >
                  {`Open ${huntName} in Housing Scout`}
                </Link>
              </Text>
              <Text
                style={{
                  margin: '0 0 10px 0',
                  fontSize: '16px',
                  lineHeight: '24px',
                  color: '#374151',
                }}
              >
                Rating links work for 7 days and ask you to confirm on the next page before saving.
              </Text>
              <Text
                style={{
                  margin: 0,
                  fontSize: '16px',
                  lineHeight: '24px',
                  color: '#374151',
                }}
              >
                Don&apos;t want daily emails?{' '}
                <Link
                  href={unsubscribeUrl}
                  style={{ color: '#1e3a8a', fontWeight: 700, textDecoration: 'underline' }}
                >
                  Pause daily emails
                </Link>
              </Text>
            </Section>
          </Container>
        </Body>
      </Tailwind>
    </Html>
  );
}

export async function renderDailyDigestEmail(
  props: DailyDigestEmailProps,
): Promise<RenderedDailyDigestEmail> {
  const subject = buildDigestSubject(props.huntName, props.listings.length, props.localDateLabel);
  const element = <DailyDigestEmail {...props} />;
  const [html, text] = await Promise.all([render(element), render(element, { plainText: true })]);
  return { subject, html, text };
}
