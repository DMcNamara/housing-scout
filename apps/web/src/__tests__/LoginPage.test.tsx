// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { LoginPage } from '../components/LoginPage.js';

afterEach(() => {
  cleanup();
});

describe('LoginPage (senior accessibility & closed Google sign-in)', () => {
  it('renders a single Google sign-in action with zero Sign Up or password inputs and passes axe', async () => {
    const onGoogleSignIn = vi.fn(async () => {});
    const { container } = render(<LoginPage onGoogleSignIn={onGoogleSignIn} />);

    const button = screen.getByRole('button', { name: 'Continue with Google' });
    expect(button).toBeTruthy();
    expect(container.querySelector('input[type="password"]')).toBeNull();
    expect(screen.queryByRole('link', { name: /sign up|create account/i })).toBeNull();

    fireEvent.click(button);
    await waitFor(() => {
      expect(onGoogleSignIn).toHaveBeenCalledTimes(1);
    });

    const results = await axe(container);
    expect(results.violations).toHaveLength(0);
  });

  it('displays plain-English INVITE_REQUIRED alert banner and passes axe', async () => {
    const { container } = render(<LoginPage errorCode="INVITE_REQUIRED" />);

    const alert = screen.getByRole('alert');
    expect(alert.textContent).toContain(
      'Housing Scout is invite-only. Ask the search owner to add your Google email address.',
    );

    const results = await axe(container);
    expect(results.violations).toHaveLength(0);
  });
});
