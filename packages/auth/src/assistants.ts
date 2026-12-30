/**
 * The AI assistants that can connect with "Allow" (ADR-0053 §2), in the versions on their own sites. No
 * other app can, and none registers itself. Both addresses come from the assistant's own public
 * document, at `clientId`, which we read when we add one here and never when someone connects. This
 * list changes by pull request.
 */
export const assistants = [
  {
    id: 'chatgpt',
    name: 'ChatGPT',
    company: 'OpenAI',
    /** The public address it identifies itself with. */
    clientId: 'https://chatgpt.com/oauth/client.json',
    /** Where our answer goes. */
    returnTo: 'https://chatgpt.com/connector_platform_oauth_redirect',
  },
  {
    id: 'claude',
    name: 'Claude',
    company: 'Anthropic',
    clientId: 'https://claude.ai/oauth/mcp-oauth-client-metadata',
    returnTo: 'https://claude.ai/api/mcp/auth_callback',
  },
] as const;

export type Assistant = (typeof assistants)[number];

/** The assistant that identifies itself with exactly `clientId`, if we know it. */
export const assistantWith = (clientId: string | null) =>
  assistants.find((assistant) => assistant.clientId === clientId);
