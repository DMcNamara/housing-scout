import type { ApplicationStatus, FeedbackRating } from '@housing-scout/shared';
import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

/**
 * Senior-accessible, zero-JavaScript pages for zero-login email actions.
 * Rendered with React so every dynamic value is escaped by default.
 */

const PAGE_CSS = `
*, *::before, *::after { box-sizing: border-box; }
body {
  margin: 0;
  padding: 24px 16px;
  background: #f5f5f4;
  color: #111827;
  font-family: system-ui, -apple-system, Roboto, Helvetica, Arial, sans-serif;
  font-size: 18px;
  line-height: 1.6;
}
main {
  max-width: 640px;
  margin: 0 auto;
  background: #ffffff;
  border: 2px solid #d6d3d1;
  border-radius: 12px;
  padding: 28px 24px;
}
.eyebrow { margin: 0 0 8px 0; font-size: 16px; font-weight: 700; color: #1e3a8a; letter-spacing: 0.02em; }
h1 { margin: 0 0 12px 0; font-size: 28px; line-height: 1.25; color: #111827; }
p { margin: 0 0 16px 0; color: #1f2937; }
.meta { margin: 0 0 20px 0; padding: 14px 16px; background: #f5f5f4; border-radius: 8px; border: 1px solid #d6d3d1; }
.meta-hunt { margin: 0 0 6px 0; font-size: 16px; color: #374151; }
.meta-title { margin: 0 0 4px 0; font-size: 20px; font-weight: 800; color: #111827; }
.badge { display: inline-block; padding: 6px 14px; border-radius: 6px; font-weight: 700; font-size: 18px; border: 2px solid transparent; }
label { display: block; font-weight: 700; margin-bottom: 6px; color: #111827; }
.hint { margin: 0 0 8px 0; font-size: 16px; color: #374151; }
textarea {
  width: 100%; min-height: 120px; padding: 12px; border: 2px solid #57534e; border-radius: 8px;
  font-family: inherit; font-size: 18px; line-height: 1.5; color: #111827; background: #ffffff; margin-bottom: 20px;
}
textarea:focus, button:focus, a:focus { outline: 3px solid #1e3a8a; outline-offset: 2px; }
.btn {
  display: inline-block; width: 100%; min-height: 52px; padding: 14px 20px; border: none; border-radius: 8px;
  background: #1e3a8a; color: #ffffff; font-family: inherit; font-size: 18px; font-weight: 700;
  text-align: center; text-decoration: none; cursor: pointer;
}
.btn-secondary { background: #ffffff; color: #1e3a8a; border: 2px solid #1e3a8a; margin-top: 12px; }
`;

export const RATING_META: Record<
  FeedbackRating,
  { label: string; bg: string; border: string; text: string; buttonBg: string }
> = {
  interested: {
    label: 'Interested',
    bg: '#ecfdf5',
    border: '#065f46',
    text: '#064e3b',
    buttonBg: '#065f46',
  },
  maybe: {
    label: 'Maybe',
    bg: '#fffbeb',
    border: '#92400e',
    text: '#78350f',
    buttonBg: '#92400e',
  },
  not_a_fit: {
    label: 'Not a Fit',
    bg: '#f3f4f6',
    border: '#374151',
    text: '#111827',
    buttonBg: '#374151',
  },
};

const STATUS_LABELS: Record<ApplicationStatus, string> = {
  new: 'New',
  reviewing: 'Reviewing',
  interested: 'Interested',
  applied: 'Applied',
  waitlisted: 'Waitlisted',
  passed: 'Passed',
  unavailable: 'No longer available',
};

function PageShell({ title, children }: { title: string; children: ReactNode }) {
  return (
    <html lang="en">
      <head>
        <meta charSet="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <title>{`${title} — Housing Scout`}</title>
        {/* PAGE_CSS has no quotes, ampersands or angle brackets, so React's text escaping leaves it intact. */}
        <style>{PAGE_CSS}</style>
      </head>
      <body>
        <main>
          <p className="eyebrow">HOUSING SCOUT</p>
          {children}
        </main>
      </body>
    </html>
  );
}

function renderPage(element: ReactNode): string {
  return `<!doctype html>${renderToStaticMarkup(element)}`;
}

function RatingBadge({ rating, prefix }: { rating: FeedbackRating; prefix: string }) {
  const meta = RATING_META[rating];
  return (
    <span
      className="badge"
      style={{ background: meta.bg, borderColor: meta.border, color: meta.text }}
    >
      {`${prefix}: ${meta.label}`}
    </span>
  );
}

export function renderInvalidTokenPage(actionLabel: string, loginUrl: string): string {
  return renderPage(
    <PageShell title="Link Not Valid">
      <h1>We could not verify this link</h1>
      <p>
        {`This ${actionLabel} link looks incomplete or was changed. Please sign in with Google to continue safely.`}
      </p>
      <a className="btn" href={loginUrl}>
        Sign in with Google
      </a>
    </PageShell>,
  );
}

export function renderExpiredTokenPage(actionLabel: string, loginUrl: string): string {
  return renderPage(
    <PageShell title="Link Expired">
      <h1>This link has expired</h1>
      <p>
        {`Email ${actionLabel} links work for 7 days to help keep your search secure. Sign in with Google to view and update your listings.`}
      </p>
      <a className="btn" href={loginUrl}>
        Sign in with Google
      </a>
    </PageShell>,
  );
}

export function renderPermissionDeniedPage(loginUrl: string): string {
  return renderPage(
    <PageShell title="Cannot Save Rating">
      <h1>You no longer have permission to rate listings</h1>
      <p>
        Only active Owners and Editors on this housing search can submit ratings. Ask the search
        owner if you believe this is a mistake.
      </p>
      <a className="btn" href={loginUrl}>
        Sign in with Google
      </a>
    </PageShell>,
  );
}

export function renderNotFoundPage(message: string, loginUrl: string): string {
  return renderPage(
    <PageShell title="Not Found">
      <h1>We could not find that item</h1>
      <p>{message}</p>
      <a className="btn" href={loginUrl}>
        Open Housing Scout
      </a>
    </PageShell>,
  );
}

export function renderVoteConfirmPage(params: {
  token: string;
  rating: FeedbackRating;
  huntName: string;
  listingTitle: string;
  location: string;
  currentStatus: ApplicationStatus;
  feedUrl: string;
}): string {
  const meta = RATING_META[params.rating];
  return renderPage(
    <PageShell title={`Confirm Rating: ${meta.label}`}>
      <h1>Confirm your rating</h1>
      <div className="meta">
        <p className="meta-hunt">{params.huntName}</p>
        <p className="meta-title">{params.listingTitle}</p>
        {params.location ? <p>{params.location}</p> : null}
        <p>{`Current status: ${STATUS_LABELS[params.currentStatus]}`}</p>
        <RatingBadge rating={params.rating} prefix="Your choice" />
      </div>
      {params.currentStatus === 'unavailable' ? (
        <p>
          <strong>This home was marked as no longer available.</strong> You can still save your
          rating, but the home will stay marked as unavailable.
        </p>
      ) : null}
      <p>
        Nothing has been saved yet. Click <strong>Confirm Rating</strong> below to save your vote.
      </p>
      <form method="POST" action="/api/email-actions/vote">
        <input type="hidden" name="token" value={params.token} />
        <label htmlFor="commentText">Optional note (why you picked this)</label>
        <p id="commentHint" className="hint">
          Tip: On a phone or tablet, tap the microphone icon on your keyboard to dictate.
        </p>
        <textarea
          id="commentText"
          name="commentText"
          maxLength={2000}
          aria-describedby="commentHint"
          placeholder="For example: Good rent and elevator, or too far from family."
        />
        <button className="btn" type="submit" style={{ background: meta.buttonBg }}>
          Confirm Rating
        </button>
      </form>
      <a className="btn btn-secondary" href={params.feedUrl}>
        Open full listing feed
      </a>
    </PageShell>,
  );
}

export function renderVoteReceiptPage(params: {
  rating: FeedbackRating;
  listingTitle: string;
  isUnavailable: boolean;
  commentText: string | null;
  feedUrl: string;
}): string {
  return renderPage(
    <PageShell title="Rating Saved">
      <h1>Thank you — your rating is saved</h1>
      <div className="meta">
        <p className="meta-title">{params.listingTitle}</p>
        <RatingBadge rating={params.rating} prefix="Saved as" />
        {params.commentText ? (
          <p style={{ margin: '12px 0 0 0' }}>
            <strong>Your note:</strong> {params.commentText}
          </p>
        ) : null}
      </div>
      {params.isUnavailable ? <p>This home is still marked as no longer available.</p> : null}
      <p>You can close this tab now, or open Housing Scout to see all your matches.</p>
      <a className="btn" href={params.feedUrl}>
        Open Housing Scout
      </a>
    </PageShell>,
  );
}

export function renderUnsubscribeConfirmPage(params: {
  token: string;
  huntName: string;
  alreadyPaused: boolean;
  feedUrl: string;
}): string {
  return renderPage(
    <PageShell title="Pause Daily Emails">
      <h1>{`Pause daily emails for ${params.huntName}?`}</h1>
      <p>
        {params.alreadyPaused
          ? 'Daily email digests are already paused for this housing search.'
          : 'Nothing has been changed yet. Click the button below to stop receiving daily email digests for this housing search. You can still view matches anytime by signing in.'}
      </p>
      <form method="POST" action="/api/email-actions/unsubscribe">
        <input type="hidden" name="token" value={params.token} />
        <button className="btn" type="submit">
          Pause Daily Emails
        </button>
      </form>
      <a className="btn btn-secondary" href={params.feedUrl}>
        Keep emails and open Housing Scout
      </a>
    </PageShell>,
  );
}

export function renderUnsubscribeReceiptPage(params: {
  huntName: string;
  feedUrl: string;
}): string {
  return renderPage(
    <PageShell title="Daily Emails Paused">
      <h1>Daily emails paused</h1>
      <p>
        Daily email digests are now paused for <strong>{params.huntName}</strong>. You can turn them
        back on anytime inside Housing Scout.
      </p>
      <a className="btn" href={params.feedUrl}>
        Open Housing Scout
      </a>
    </PageShell>,
  );
}
