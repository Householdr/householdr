import { tokenPath } from './token-request';

// Where an assistant finds out how to connect with "Allow" (ADR-0053 §5), as the MCP specification
// asks: a document about the MCP server, which names one about who gives the tokens. Both are us.

/** The page where a person allows it (§3). */
export const allowPath = '/allow';

/** The address of the first document: that of `/mcp`, by RFC 9728 §3.1. */
export const resourceDocument = '/.well-known/oauth-protected-resource/mcp';

/** Whether assistants can connect with "Allow" here: not while access keys are off either (§5). */
export const allowsAssistants = ({ flags }: Pick<App.Locals, 'flags'>) =>
  flags['access-keys'] && flags['allow-assistants'];

/** What the MCP server of the instance at `origin` is, and who gives tokens for it (RFC 9728 §2). */
export const aboutResource = (origin: string) => ({
  resource: `${origin}/mcp`,
  resource_name: 'Householdr',
  authorization_servers: [origin],
  bearer_methods_supported: ['header'],
});

/** Where to ask for tokens, and all that we do of OAuth (RFC 8414 §2). */
export const aboutTokens = (origin: string) => ({
  issuer: origin,
  authorization_endpoint: `${origin}${allowPath}`,
  token_endpoint: `${origin}${tokenPath}`,
  response_types_supported: ['code'],
  response_modes_supported: ['query'],
  grant_types_supported: ['authorization_code', 'refresh_token'],
  code_challenge_methods_supported: ['S256'],
  // An assistant has no secret with us (ADR-0053 §4), and says who it is with its public address (§2).
  token_endpoint_auth_methods_supported: ['none'],
  client_id_metadata_document_supported: true,
  authorization_response_iss_parameter_supported: true,
});
