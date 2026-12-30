# ADR-0026: An MCP server for AI assistants

- **Status:** Accepted (2026-12-28, Jens); that `/mcp` publishes no OAuth metadata, and that an "Allow"
  button would serve the API too (§2), are superseded by
  [ADR-0053](0053-connect-an-assistant-with-allow.md)
- **Date:** 2026-10-08, revised 2026-12-28
- **Deciders:** Jens
- **Related:** [ADR-0025](0025-public-api-and-connected-apps.md) (the API and access keys);
  [ADR-0012](0012-privacy-and-data-protection.md) §8 (who receives data);
  [ADR-0023](0023-application-layer.md) §1, §6 (use cases and adapters)

## Context

AI assistants can use other services through the Model Context Protocol (MCP). Someone might ask theirs
"what do I still have to do today?" or say "the dishes are done".

[ADR-0025](0025-public-api-and-connected-apps.md) decides what a tool outside the app can reach, and how
it gets in. MCP is a second way to ask for the same three things, so little is left to decide here.

## Decision

### 1. Three tools

The web app serves MCP at **`/mcp`**, in the free core, on every instance.

| Tool | Same as | Marked as |
|---|---|---|
| My tasks | `GET /api/v1/tasks` | Only reads |
| Mark done | `PUT /api/v1/tasks/{id}/done` | Changes something, can be undone |
| Undo | `DELETE /api/v1/tasks/{id}/done` | Changes something |

- Each tool calls the use case directly, not the API. What it may do and show is ADR-0025's, without
  exception.
- A key that only reads shows only the first tool, and calling another with it is refused too.
- Tools only: no resources, prompts, or requests from us to the assistant.

### 2. The same access key

- The assistant sends an access key (ADR-0025 §2) in the `Authorization` header. So it is for adults, ends
  where a key ends, and is made on the same page.
- An assistant that accepts a bearer token for an MCP server of your own can connect without extra work on
  our side, over Streamable HTTP and HTTPS. According to their documentation of 28 December 2026, Claude
  and Mistral's assistant ([connectors](https://docs.mistral.ai/vibe/work/web/connectors/mcp-connectors))
  do. ChatGPT offers only OAuth or no sign-in at all, so it can't connect yet.
- The page says which kind of assistant works, without promising brands, and that a key belongs only in a
  connector of your own (ADR-0025 §3).
- The specification makes authorisation optional, and asks servers that offer it over HTTP to use OAuth.
  We don't claim to: `/mcp` publishes no OAuth metadata. If an "Allow" button comes (ADR-0025 §5), it
  serves both.

### 3. What reaches the assistant

- The company behind the assistant gets the names and times of your tasks and your household's name, and
  can keep them under its own terms. The page says so before a key is made (ADR-0025 §3).
- Names that members typed are data: each is a field of its own in the result, and never part of a tool's
  name or description.
- The tools that change something are marked, so an assistant can ask you first. Whether it does is up to
  the assistant, and we can't check it. That is why the most our tools let it do is mark your own tasks
  done, which you can undo. What it does with other tools is outside our reach.
- The page says before a key is made that an assistant acts on what it reads, and that others in the
  household typed some of those task names (ADR-0025 §3).

### 4. The protocol

- The current version, 2026-07-28, where each request stands on its own and nothing is kept between two.
  The official SDK also answers older clients that way, and we leave that on.
- As the specification requires, a request from another website's page is refused, by its `Origin`. The SDK
  leaves that check and the key to us, so both are ours to build and test.
- The specification also asks for a limit on tool calls. Each request counts for the key's limit (ADR-0025
  §4).
- The list of tools differs for each key, so it is marked private, and answers are never cached.

## Alternatives considered

- **A program that people install.** Needs installing and updating, and doesn't work on a phone.
- **MCP on top of the public API.** An extra step that gives nothing new.
- **Only reading.** Safer, but "the dishes are done" is what makes it useful. Who wants only reading makes
  a key that only reads.
- **Writing the protocol ourselves.** Three tools are little code, but the protocol still
  changes with every dated version.
- **No API, only MCP.** Screens and scripts don't speak MCP.

## Consequences

- One new dependency, the official TypeScript SDK's server package, `@modelcontextprotocol/server`
  (CODE-22).
- The protocol changes with dated versions, so this needs a look whenever one comes out.
- One small to medium pull request after those of ADR-0025, behind the same release flag: the three tools,
  tested like endpoints, and a paragraph on the page about assistants.
