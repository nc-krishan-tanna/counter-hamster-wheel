/**
 * The MCP server (C2): three tools at /mcp over Streamable HTTP, thin wrappers over the same
 * domain operations as /v1, so their rules (organisation, roles, validation) apply unchanged.
 * Stateless: one server per request, no session kept in the process (NFR4.1).
 */
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { z } from 'zod';
import type { RouteContext } from '../app.ts';
import type { Principal } from '../access/principal.ts';
import { ProblemError, problemBody } from '../domain/errors.ts';
import type { ProposalInput } from '../domain/propose.ts';
import type { KnowledgeQuery } from '../query/index.ts';
import { itemView } from '../views.ts';

/** The tool registry the CI isolation check reads (NFR14.3). */
export const TOOL_NAMES = [
  'search_knowledge',
  'get_item',
  'get_item_links',
  'propose_change',
] as const;

/** U3: a built-in or organisation type key (BR1.1). */
const typeKey = z.string().regex(/^[a-z][a-z0-9-]{1,39}$/);

const ownerRef = z.object({ kind: z.enum(['user', 'group', 'agent']), ref_id: z.string().max(64) });
const linkRef = z.object({ toItemId: z.string().max(64), linkType: z.string().max(40) });

type ToolResult = { content: { type: 'text'; text: string }[]; isError?: boolean };

/** U14 (C2, no new tool): `search_knowledge` returns the same labelled results as `GET /query/search`. */
type LabelledSearch = Pick<KnowledgeQuery, 'search'>;

export function createMcpServer(
  ctx: RouteContext,
  principal: Principal,
  itemUrl: (itemId: string) => string,
  query: LabelledSearch,
) {
  const server = new McpServer({ name: 'context-engine', version: '1.0.0' });
  const { metrics } = ctx;
  const { propose, readItem, itemLinks } = ctx.knowledge;

  /** Times each call; returns problems as `isError` with the C1 code (C2 errors). */
  const tool =
    <A>(name: (typeof TOOL_NAMES)[number], run: (args: A) => Promise<unknown>) =>
    async (args: A): Promise<ToolResult> => {
      const end = metrics.mcpToolDuration.startTimer({ tool: name });
      try {
        const result = await run(args);
        end({ outcome: 'ok' });
        return { content: [{ type: 'text', text: JSON.stringify(result) }] };
      } catch (error) {
        const problem = error instanceof ProblemError ? error : new ProblemError('internal');
        end({ outcome: problem.code });
        if (!(error instanceof ProblemError)) ctx.logError(error);
        const { code, title, errors } = problemBody(problem) as {
          code: string;
          title: string;
          errors?: unknown;
        };
        return {
          isError: true,
          content: [
            { type: 'text', text: JSON.stringify({ code, title, ...(errors ? { errors } : {}) }) },
          ],
        };
      }
    };

  server.registerTool(
    'search_knowledge',
    {
      description:
        'Search approved organisational knowledge by title and content. Returns at most 50 items.',
      inputSchema: {
        query: z.string().max(200),
        type: typeKey.optional(),
        limit: z.number().int().min(1).max(50).optional(),
      },
    },
    tool('search_knowledge', async (args: { query: string; type?: string; limit?: number }) => {
      const { results } = await query.search(
        principal,
        {
          q: args.query,
          ...(args.type ? { type: args.type } : {}),
          ...(args.limit !== undefined ? { limit: args.limit } : {}),
        },
        itemUrl,
      );
      return {
        results: results.map((r) => ({
          itemId: r.itemId,
          title: r.title,
          type: r.type,
          status: 'approved',
          owners: r.owners.map((o) => ({ kind: o.kind, refId: o.ref_id, name: o.name })),
          sources: r.sources,
          lastReviewedAt: r.lastReviewedAt,
          freshness: r.freshness,
          pendingChange: r.pendingChange,
          url: r.url,
        })),
      };
    }),
  );

  server.registerTool(
    'get_item',
    {
      description:
        'Read one item: its approved version, owners, sources and links. Open proposals are listed apart as not yet approved.',
      inputSchema: { itemId: z.string().max(64) },
    },
    tool('get_item', async (args: { itemId: string }) => {
      const v = itemView(await readItem(principal, args.itemId));
      return {
        itemId: v.itemId,
        type: v.type,
        title: v.title,
        content: v.content,
        why: v.why,
        owners: v.owners,
        unowned: v.unowned,
        sources: v.sources,
        lastReviewedAt: v.lastReviewedAt,
        reviewPeriodDays: v.reviewPeriodDays,
        freshness: v.freshness,
        appliesTo: v.appliesTo,
        version: v.version,
        links: v.links,
        url: itemUrl(v.itemId),
        pendingProposals: v.openProposals.map((p) => ({
          proposalId: p.proposalId,
          kind: p.kind,
          origin: p.origin,
          reason: p.reason,
          changes: p.changes,
          status: 'not yet approved',
        })),
      };
    }),
  );

  server.registerTool(
    'get_item_links',
    {
      description:
        'The links of one item, both ways, with archived items marked, and the items one or two links away.',
      inputSchema: {
        itemId: z.string().max(64),
        depth: z.number().int().min(1).max(2).optional(),
        includeArchived: z.boolean().optional(),
      },
    },
    tool(
      'get_item_links',
      async (args: { itemId: string; depth?: number; includeArchived?: boolean }) => {
        const r = await itemLinks(principal, args.itemId, {
          depth: args.depth ?? 1,
          includeArchived: args.includeArchived ?? false,
        });
        return {
          links: r.links.map((l) => ({ ...l, url: itemUrl(l.itemId) })),
          neighbours: r.neighbours,
        };
      },
    ),
  );

  server.registerTool(
    'propose_change',
    {
      description:
        'Propose a new item, a change, or a link change. Nothing changes until a human owner approves it. Repeat with the same idempotencyKey to get the same proposal.',
      inputSchema: {
        kind: z.enum(['create', 'change', 'add-link', 'remove-link']),
        itemId: z.string().max(64).optional(),
        baseVersionId: z.string().max(64).optional(),
        reason: z.string().max(10000),
        changes: z.object({
          title: z.string().max(200).optional(),
          type: z.string().max(40).optional(),
          content: z.string().max(100000).optional(),
          why: z.string().max(20000).nullable().optional(),
          owners: z.array(ownerRef).max(50).optional(),
          sources: z
            .array(z.object({ title: z.string().max(200), url: z.string().max(2000).optional() }))
            .max(50)
            .optional(),
          addLinks: z.array(linkRef).max(50).optional(),
          removeLinks: z.array(linkRef).max(50).optional(),
          // U3: the same knowledge fields as POST /v1/proposals.
          typeFields: z.record(z.string().max(40), z.unknown()).optional(),
          appliesTo: z
            .object({
              include: z
                .array(
                  z.object({ kind: z.enum(['user', 'group', 'role']), ref: z.string().max(64) }),
                )
                .max(100),
              except: z
                .array(z.object({ kind: z.enum(['user', 'group']), ref: z.string().max(64) }))
                .max(100)
                .optional(),
            })
            .nullable()
            .optional(),
          reviewPeriodDays: z.number().int().min(1).max(3650).optional(),
          status: z.enum(['archived']).optional(),
          approvalRule: z
            .enum(['item-owners-only', 'item-or-context-owners', 'context-owners-only'])
            .nullable()
            .optional(),
          validUntil: z.string().max(10).nullable().optional(),
          stillRelevantWhile: z.string().max(2000).nullable().optional(),
        }),
        idempotencyKey: z.string().min(1).max(200),
      },
    },
    tool('propose_change', async (args: ProposalInput & { idempotencyKey: string }) => {
      const { idempotencyKey, ...input } = args;
      const p = await propose(principal, input, { idempotencyKey, channel: 'mcp' });
      return {
        proposalId: p.proposalId,
        itemId: p.itemId,
        kind: p.kind,
        status: p.status,
        origin: p.origin,
        createdAt: p.createdAt,
      };
    }),
  );

  return server;
}

/** Handles one MCP HTTP request statelessly and returns the Fetch API response. */
export async function handleMcpRequest(
  ctx: RouteContext,
  principal: Principal,
  itemUrl: (itemId: string) => string,
  request: Request,
  parsedBody: unknown,
  query: LabelledSearch,
): Promise<Response> {
  const server = createMcpServer(ctx, principal, itemUrl, query);
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });
  await server.connect(transport);
  try {
    return await transport.handleRequest(request, { parsedBody });
  } finally {
    await server.close();
  }
}
