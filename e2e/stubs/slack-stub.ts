/**
 * A stand-in for Slack's Web API for the end-to-end check (compose.chat-test.yaml). It runs on its
 * own in a plain Node container, so it imports nothing but `node:` modules.
 *
 *   POST /api/auth.test                      the api's key check: the bot token `xoxb-e2e-<team id>`
 *                                            answers with that team id (anything else: invalid_auth)
 *   GET  /api/users.info?user=<id>           the email the test registered for that Slack user
 *   POST /api/chat.postEphemeral | chat.postMessage   recorded, answered ok
 *   POST /response/<id>                      a button click's `response_url`, recorded
 *   PUT  /_users/<id>   { email }            the test teaches the stub who a Slack user is
 *   GET  /_calls                             everything recorded, oldest first
 *   DELETE /_calls                           forget the record
 *   GET  /health                             for the Compose health check
 *
 * Nothing here is a secret: the tokens are made-up test strings and the record is only read from
 * the host's loopback address.
 */
import { createServer, type IncomingMessage } from 'node:http';

interface Call {
  at: number;
  path: string;
  authorization: string | undefined;
  body: unknown;
}

const PORT = Number(process.env.STUB_PORT || 4000);
const TOKEN_PREFIX = 'xoxb-e2e-';
const calls: Call[] = [];
const emails = new Map<string, string>();

const readBody = (req: IncomingMessage) =>
  new Promise<string>((resolve, reject) => {
    let text = '';
    req.setEncoding('utf8');
    req.on('data', (chunk: string) => (text += chunk));
    req.on('end', () => resolve(text));
    req.on('error', reject);
  });

const parse = (text: string): unknown => {
  try {
    return text ? JSON.parse(text) : undefined;
  } catch {
    return text;
  }
};

const server = createServer((req, res) => {
  void (async () => {
    const url = new URL(req.url ?? '/', 'http://stub');
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    const text = await readBody(req);
    const authorization = req.headers.authorization;

    if (req.method === 'GET' && url.pathname === '/health') return send(200, { ok: true });
    if (url.pathname === '/_calls') {
      if (req.method === 'DELETE') calls.length = 0;
      return send(200, { calls });
    }
    if (req.method === 'PUT' && url.pathname.startsWith('/_users/')) {
      const body = parse(text) as { email?: string } | undefined;
      emails.set(decodeURIComponent(url.pathname.slice('/_users/'.length)), body?.email ?? '');
      return send(200, { ok: true });
    }

    if (url.pathname === '/api/auth.test') {
      const token = (authorization ?? '').replace(/^Bearer\s+/i, '');
      if (!token.startsWith(TOKEN_PREFIX) || token.length === TOKEN_PREFIX.length)
        return send(200, { ok: false, error: 'invalid_auth' });
      const team = token.slice(TOKEN_PREFIX.length);
      return send(200, { ok: true, team_id: team, team: `E2E ${team}` });
    }
    if (url.pathname === '/api/users.info') {
      const id = url.searchParams.get('user') ?? '';
      const email = emails.get(id);
      return send(
        200,
        email
          ? { ok: true, user: { id, profile: { email } } }
          : { ok: false, error: 'user_not_found' },
      );
    }
    if (
      req.method === 'POST' &&
      (url.pathname === '/api/chat.postEphemeral' ||
        url.pathname === '/api/chat.postMessage' ||
        url.pathname.startsWith('/response/'))
    ) {
      calls.push({ at: Date.now(), path: url.pathname, authorization, body: parse(text) });
      return send(200, { ok: true });
    }
    return send(404, { ok: false, error: 'unknown_method' });
  })().catch(() => {
    res.writeHead(500).end();
  });
});

server.listen(PORT, '0.0.0.0', () => console.log(`slack-stub listening on ${PORT}`));
process.once('SIGTERM', () => server.close(() => process.exit(0)));
