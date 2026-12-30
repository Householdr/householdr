import { refusal, withAccessKey } from '#lib/server/access-key.js';
import { allowsAssistants, resourceDocument } from '#lib/server/assistant-addresses.js';
import { answerMcp } from '#lib/server/mcp.js';
import type { RequestHandler } from './$types';

// The MCP server, for someone's own AI assistant with their access key (ADR-0026), or with the token of
// a connection they allowed (ADR-0053 §1).
export const POST: RequestHandler = (event) => {
  const { locals, request, url } = event;
  // Another website's page is refused, as the protocol requires (ADR-0026 §4).
  const origin = request.headers.get('origin');
  if (locals.flags['access-keys'] && origin !== null && origin !== url.origin) {
    return refusal(403, 'other-origin');
  }
  const document = allowsAssistants(locals) ? `${url.origin}${resourceDocument}` : undefined;
  return withAccessKey(
    event,
    async (holder) => {
      // Several calls in one request, as an old version allowed, would count as one for the key's limit.
      const body: unknown = await request
        .clone()
        .json()
        .catch(() => null);
      if (Array.isArray(body)) return refusal(400, 'one-at-a-time');
      const response = await answerMcp(request, locals, holder);
      const headers = new Headers(response.headers);
      headers.set('cache-control', 'no-store');
      return new Response(response.body, { status: response.status, headers });
    },
    { document },
  );
};
