import { describe, expect, it } from 'vitest';
import { DEFAULT_TEST_DATABASE_URL, resolveTestDatabaseUrl } from './test-db.js';

describe('resolveTestDatabaseUrl', () => {
  it('defaults to the dedicated housing_scout_test database', () => {
    expect(resolveTestDatabaseUrl({})).toBe(DEFAULT_TEST_DATABASE_URL);
  });

  it('refuses to run against the development database housing_scout', () => {
    expect(() =>
      resolveTestDatabaseUrl({
        TEST_DATABASE_URL: 'postgres://housing:housing@localhost:5432/housing_scout',
      }),
    ).toThrow(/housing_scout/);
  });

  it('refuses to run against a database name without "test"', () => {
    expect(() =>
      resolveTestDatabaseUrl({
        TEST_DATABASE_URL: 'postgres://housing:housing@localhost:5432/housing_prod',
      }),
    ).toThrow(/must contain "test"/i);
  });

  it('refuses when TEST_DATABASE_URL points to the same target as DATABASE_URL', () => {
    expect(() =>
      resolveTestDatabaseUrl({
        DATABASE_URL: 'postgres://housing:housing@localhost:5432/my_test_db',
        TEST_DATABASE_URL: 'postgres://other:other@LOCALHOST:5432/my_test_db',
      }),
    ).toThrow(/matches DATABASE_URL/);
  });

  it('allows a distinct test database even when DATABASE_URL is set', () => {
    const testUrl = 'postgres://housing:housing@localhost:5433/housing_scout_test';
    expect(
      resolveTestDatabaseUrl({
        DATABASE_URL: 'postgres://housing:housing@localhost:5432/housing_scout',
        TEST_DATABASE_URL: testUrl,
      }),
    ).toBe(testUrl);
  });
});
