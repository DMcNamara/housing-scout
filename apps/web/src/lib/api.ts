import type {
  AddMemberRequest,
  AddMemberResponse,
  ApiErrorEnvelope,
  CreateHuntRequest,
  CreateListingFeedbackRequest,
  CreateListingFeedbackResponse,
  CreateSourceRequest,
  CreateSourceResponse,
  DeleteMemberResponse,
  HealthResponse,
  HuntDetailResponse,
  JudgeTier,
  ListHuntsResponse,
  ListingTriageTab,
  ListListingsResponse,
  ListRunsResponse,
  ListSeenListingsQuery,
  ListSeenListingsResponse,
  ListSourcesResponse,
  ManualListingRequest,
  ManualListingResponse,
  OpsSummaryResponse,
  OpsSummaryWindow,
  PreviewPreferencesRequest,
  PreviewPreferencesResponse,
  TriggerRunRequest,
  TriggerRunResponse,
  UpdateHuntCriteriaRequest,
  UpdateHuntCriteriaResponse,
  UpdateHuntPreferencesRequest,
  UpdateHuntPreferencesResponse,
  UpdateListingStatusRequest,
  UpdateListingStatusResponse,
  UpdateMemberRequest,
  UpdateMemberResponse,
  UpdateSourceRequest,
  UpdateSourceResponse,
} from '@housing-scout/shared';

export interface AuthUser {
  id: string;
  name: string;
  email: string;
}

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly requestId?: string;

  constructor(status: number, code: string, message: string, requestId?: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.requestId = requestId;
  }
}

async function requestJson<T>(url: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  if (init.body !== undefined && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const response = await fetch(url, {
    ...init,
    credentials: 'include',
    headers,
  });

  if (!response.ok) {
    let code = 'REQUEST_FAILED';
    let message = 'Something went wrong. Please try again.';
    let requestId: string | undefined;
    try {
      const payload = (await response.json()) as Partial<ApiErrorEnvelope>;
      if (payload?.error) {
        code = payload.error.code || code;
        message = payload.error.message || message;
        requestId = payload.error.requestId;
      }
    } catch {
      // Keep fallback message when response is not JSON.
    }
    throw new ApiError(response.status, code, message, requestId);
  }

  return (await response.json()) as T;
}

export async function fetchCurrentUser(): Promise<AuthUser | null> {
  const response = await fetch('/api/me', { credentials: 'include' });
  if (response.status === 401) {
    return null;
  }
  if (!response.ok) {
    throw new ApiError(response.status, 'ME_FAILED', 'Unable to verify sign-in status.');
  }
  const data = (await response.json()) as { user: AuthUser };
  return data.user;
}

export function fetchHealth(): Promise<HealthResponse> {
  return requestJson<HealthResponse>('/health');
}

export function listHunts(): Promise<ListHuntsResponse> {
  return requestJson<ListHuntsResponse>('/api/hunts');
}

export function fetchHuntDetail(huntId: string): Promise<HuntDetailResponse> {
  return requestJson<HuntDetailResponse>(`/api/hunts/${encodeURIComponent(huntId)}`);
}

export function previewPreferences(
  body: PreviewPreferencesRequest,
): Promise<PreviewPreferencesResponse> {
  return requestJson<PreviewPreferencesResponse>('/api/hunts/preview-preferences', {
    method: 'POST',
    body: JSON.stringify(body),
  });
}

export function createHunt(body: CreateHuntRequest): Promise<HuntDetailResponse> {
  return requestJson<HuntDetailResponse>('/api/hunts', {
    method: 'POST',
    body: JSON.stringify(body),
  });
}

export function updateHuntCriteria(
  huntId: string,
  body: UpdateHuntCriteriaRequest,
): Promise<UpdateHuntCriteriaResponse> {
  return requestJson<UpdateHuntCriteriaResponse>(
    `/api/hunts/${encodeURIComponent(huntId)}/criteria`,
    {
      method: 'PATCH',
      body: JSON.stringify(body),
    },
  );
}

export function updateHuntPreferences(
  huntId: string,
  body: UpdateHuntPreferencesRequest,
): Promise<UpdateHuntPreferencesResponse> {
  return requestJson<UpdateHuntPreferencesResponse>(
    `/api/hunts/${encodeURIComponent(huntId)}/preferences`,
    {
      method: 'PATCH',
      body: JSON.stringify(body),
    },
  );
}

export function addHuntMember(huntId: string, body: AddMemberRequest): Promise<AddMemberResponse> {
  return requestJson<AddMemberResponse>(`/api/hunts/${encodeURIComponent(huntId)}/members`, {
    method: 'POST',
    body: JSON.stringify(body),
  });
}

export function updateHuntMember(
  huntId: string,
  memberId: string,
  body: UpdateMemberRequest,
): Promise<UpdateMemberResponse> {
  return requestJson<UpdateMemberResponse>(
    `/api/hunts/${encodeURIComponent(huntId)}/members/${encodeURIComponent(memberId)}`,
    {
      method: 'PATCH',
      body: JSON.stringify(body),
    },
  );
}

export function deleteHuntMember(huntId: string, memberId: string): Promise<DeleteMemberResponse> {
  return requestJson<DeleteMemberResponse>(
    `/api/hunts/${encodeURIComponent(huntId)}/members/${encodeURIComponent(memberId)}`,
    {
      method: 'DELETE',
    },
  );
}

export interface ListHuntListingsParams {
  tab?: ListingTriageTab;
  status?: string;
  tier?: JudgeTier;
  cursor?: string;
  limit?: number;
}

export function listHuntListings(
  huntId: string,
  params: ListHuntListingsParams = {},
): Promise<ListListingsResponse> {
  const query = new URLSearchParams();
  if (params.tab) query.set('tab', params.tab);
  if (params.status) query.set('status', params.status);
  if (params.tier) query.set('tier', params.tier);
  if (params.cursor) query.set('cursor', params.cursor);
  if (params.limit !== undefined) query.set('limit', String(params.limit));
  const qs = query.toString();
  return requestJson<ListListingsResponse>(
    `/api/hunts/${encodeURIComponent(huntId)}/listings${qs ? `?${qs}` : ''}`,
  );
}

export function submitManualListing(
  huntId: string,
  body: ManualListingRequest,
): Promise<ManualListingResponse> {
  return requestJson<ManualListingResponse>(
    `/api/hunts/${encodeURIComponent(huntId)}/listings/manual`,
    {
      method: 'POST',
      body: JSON.stringify(body),
    },
  );
}

export function updateListingStatus(
  huntId: string,
  listingId: string,
  body: UpdateListingStatusRequest,
): Promise<UpdateListingStatusResponse> {
  return requestJson<UpdateListingStatusResponse>(
    `/api/hunts/${encodeURIComponent(huntId)}/listings/${encodeURIComponent(listingId)}/status`,
    {
      method: 'PATCH',
      body: JSON.stringify(body),
    },
  );
}

export function submitListingFeedback(
  huntId: string,
  listingId: string,
  body: CreateListingFeedbackRequest,
): Promise<CreateListingFeedbackResponse> {
  return requestJson<CreateListingFeedbackResponse>(
    `/api/hunts/${encodeURIComponent(huntId)}/listings/${encodeURIComponent(listingId)}/feedback`,
    {
      method: 'POST',
      body: JSON.stringify(body),
    },
  );
}

export function listHuntSources(huntId: string): Promise<ListSourcesResponse> {
  return requestJson<ListSourcesResponse>(`/api/hunts/${encodeURIComponent(huntId)}/sources`);
}

export function createHuntSource(
  huntId: string,
  body: CreateSourceRequest,
): Promise<CreateSourceResponse> {
  return requestJson<CreateSourceResponse>(`/api/hunts/${encodeURIComponent(huntId)}/sources`, {
    method: 'POST',
    body: JSON.stringify(body),
  });
}

export function updateHuntSource(
  huntId: string,
  sourceId: string,
  body: UpdateSourceRequest,
): Promise<UpdateSourceResponse> {
  return requestJson<UpdateSourceResponse>(
    `/api/hunts/${encodeURIComponent(huntId)}/sources/${encodeURIComponent(sourceId)}`,
    {
      method: 'PATCH',
      body: JSON.stringify(body),
    },
  );
}

export function triggerHuntRun(
  huntId: string,
  body?: TriggerRunRequest,
): Promise<TriggerRunResponse> {
  return requestJson<TriggerRunResponse>(`/api/hunts/${encodeURIComponent(huntId)}/runs`, {
    method: 'POST',
    body: JSON.stringify(body ?? {}),
  });
}

export function listHuntRuns(huntId: string, limit = 25): Promise<ListRunsResponse> {
  return requestJson<ListRunsResponse>(
    `/api/hunts/${encodeURIComponent(huntId)}/runs?limit=${encodeURIComponent(String(limit))}`,
  );
}

export function fetchOpsSummary(
  huntId: string,
  window: OpsSummaryWindow,
): Promise<OpsSummaryResponse> {
  return requestJson<OpsSummaryResponse>(
    `/api/hunts/${encodeURIComponent(huntId)}/ops/summary?window=${window}`,
  );
}

export function listSeenListings(
  huntId: string,
  query: Partial<ListSeenListingsQuery>,
): Promise<ListSeenListingsResponse> {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined) params.set(key, String(value));
  }
  return requestJson<ListSeenListingsResponse>(
    `/api/hunts/${encodeURIComponent(huntId)}/ops/seen-listings?${params.toString()}`,
  );
}
