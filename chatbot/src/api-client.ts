/**
 * The chatbot's calls to the `api` (SD2): only the internal address, with the chatbot's system
 * token, `X-Organisation-Id` from the verified lookup and, for knowledge and gap calls,
 * `X-Acting-Chat-Identity` so the api answers as the matched person. Nothing here logs a body.
 */
import type { DmReference, Link, Platform, OrganisationKeys } from './types.ts';

export class ApiError extends Error {
  readonly status: number;
  readonly code: string | undefined;
  constructor(status: number, code?: string) {
    super(`api answered ${status}`);
    this.status = status;
    this.code = code;
  }
  /** The api could not be reached or failed on its side (BR2.6, RD1). */
  get unavailable() {
    return this.status === 0 || this.status >= 500;
  }
}

export interface Owner {
  name: string | null;
}
export interface SearchResult {
  itemId: string;
  title: string;
  owners: Owner[];
  freshness: 'fresh' | 'stale';
  lastReviewedAt: string | null;
  url: string;
}
export interface Citation {
  itemId: string;
  title?: string;
  owners?: Owner[];
  url?: string;
}
export interface Answer {
  status: 'answered' | 'no-match' | 'unavailable';
  answer?: string;
  citations: Citation[];
  results: SearchResult[];
}
export interface Acting {
  platform: Platform;
  externalWorkspaceId: string;
  externalUserId: string;
}
export interface IdentityBody extends Acting {
  email?: string;
  dmReference?: DmReference;
}
export interface DeliveryRead {
  link: Link;
  platform: Platform;
  externalWorkspaceId: string;
  externalUserId: string;
  dmReference: DmReference;
  text: string;
  url: string;
}

export interface ApiClientOptions {
  baseUrl: string;
  token: string;
  fetch?: typeof fetch;
}

export function createApiClient(o: ApiClientOptions) {
  const doFetch = o.fetch ?? fetch;

  async function call<T>(
    path: string,
    init: {
      method?: string;
      organisationId?: string;
      acting?: Acting;
      body?: unknown;
      signal?: AbortSignal;
    } = {},
  ): Promise<T> {
    const headers: Record<string, string> = { authorization: `Bearer ${o.token}` };
    if (init.organisationId) headers['x-organisation-id'] = init.organisationId;
    if (init.acting)
      headers['x-acting-chat-identity'] =
        `${init.acting.platform}:${init.acting.externalWorkspaceId}:${init.acting.externalUserId}`;
    if (init.body !== undefined) headers['content-type'] = 'application/json';
    let res: Response;
    try {
      res = await doFetch(`${o.baseUrl}${path}`, {
        method: init.method ?? 'GET',
        headers,
        ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
        ...(init.signal ? { signal: init.signal } : {}),
      });
    } catch {
      throw new ApiError(0);
    }
    if (!res.ok) {
      const problem = (await res.json().catch(() => ({}))) as { code?: string; type?: string };
      throw new ApiError(res.status, problem.code ?? problem.type?.split('/').pop());
    }
    if (res.status === 204) return undefined as T;
    return (await res.json().catch(() => {
      throw new ApiError(502);
    })) as T;
  }

  const q = encodeURIComponent;
  return {
    /** BR5.2: null for the one `404` (unknown address or no links). */
    async lookup(address: string, platform: Platform, signal?: AbortSignal) {
      try {
        return await call<OrganisationKeys>(
          `/internal/chat/organisations/by-address/${q(address)}?platform=${platform}`,
          { ...(signal ? { signal } : {}) },
        );
      } catch (error) {
        if (error instanceof ApiError && error.status === 404) return null;
        throw error;
      }
    },
    identity: (organisationId: string, body: IdentityBody, signal?: AbortSignal) =>
      call<{ needsRefresh: boolean }>('/internal/chat/identities', {
        method: 'POST',
        organisationId,
        body,
        ...(signal ? { signal } : {}),
      }),
    search: (organisationId: string, acting: Acting, text: string, signal?: AbortSignal) =>
      call<{ results: SearchResult[] }>(`/v1/query/search?q=${q(text)}&limit=3`, {
        organisationId,
        acting,
        ...(signal ? { signal } : {}),
      }),
    item: (organisationId: string, acting: Acting, itemId: string, signal?: AbortSignal) =>
      call<{ content: string }>(`/v1/items/${q(itemId)}`, {
        organisationId,
        acting,
        ...(signal ? { signal } : {}),
      }),
    answer: (organisationId: string, acting: Acting, question: string, signal?: AbortSignal) =>
      call<Answer>('/v1/query/answers', {
        method: 'POST',
        organisationId,
        acting,
        body: { question },
        ...(signal ? { signal } : {}),
      }),
    gap: (
      organisationId: string,
      acting: Acting,
      question: string,
      nearestContextId?: string,
      signal?: AbortSignal,
    ) =>
      call<unknown>('/v1/gap-requests', {
        method: 'POST',
        organisationId,
        acting,
        body: { question, ...(nearestContextId ? { nearestContextId } : {}) },
        ...(signal ? { signal } : {}),
      }),
    health: (organisationId: string, linkId: string, status: 'active' | 'failing') =>
      call<undefined>(`/internal/chat/workspaces/${q(linkId)}/health`, {
        method: 'POST',
        organisationId,
        body: { status },
      }),
    notification: (organisationId: string, id: string, signal?: AbortSignal) =>
      call<DeliveryRead>(`/internal/chat/notifications/${q(id)}`, {
        organisationId,
        ...(signal ? { signal } : {}),
      }),
    delivered: (organisationId: string, id: string, signal?: AbortSignal) =>
      call<undefined>(`/internal/chat/notifications/${q(id)}/chat-delivered`, {
        method: 'POST',
        organisationId,
        ...(signal ? { signal } : {}),
      }),
    /** The api's health route: is it reachable and ready? */
    async ping(signal?: AbortSignal) {
      try {
        const res = await doFetch(`${o.baseUrl}/healthz`, signal ? { signal } : {});
        return res.ok;
      } catch {
        return false;
      }
    },
    observations: (report: unknown, signal?: AbortSignal) =>
      call<undefined>('/internal/chat/observations', {
        method: 'POST',
        body: report,
        ...(signal ? { signal } : {}),
      }),
  };
}

export type ApiClient = ReturnType<typeof createApiClient>;
