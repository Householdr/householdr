# ADR-0053: Connect an assistant with "Allow"

- **Status:** Draft
- **Date:** 2026-12-29
- **Deciders:** Jens
- **Related:** [ADR-0025](0025-public-api-and-connected-apps.md) (access keys, which this follows);
  [ADR-0026](0026-mcp-server.md) (the MCP server);
  [ADR-0008](0008-tech-stack.md) §8 (authentication);
  [ADR-0012](0012-privacy-and-data-protection.md) §2, §8 (personal data);
  [ADR-0017](0017-security-baseline.md) (security);
  [ADR-0028](0028-one-way-e-mail-changes-and-sign-in-factors.md) §3 (a factor);
  [ADR-0030](0030-recovery-codes-for-every-account.md) §2 (risky actions wait);
  [ADR-0037](0037-a-weaker-way-in-never-opens-a-stronger-one.md) (every way in)
- **Supersedes**, once accepted:
  - in ADR-0025 §5, that apps with an "Allow" button aren't there, for the assistants of §2
  - in ADR-0026 §2, that `/mcp` publishes no OAuth metadata, and that an "Allow" button would serve the
    API too
  - in ADR-0017 §4, for one address each, the origin check and `form-action` (§5)

## Context

An AI assistant connects with an access key today: you make one and paste it (ADR-0026 §2). ChatGPT
doesn't take a key. It only connects through a page where you press "Allow", which is OAuth. ADR-0025 §5
left that for an ADR of its own that says who asked for it: Jens did, on 2026-12-29.

What the documentation says on 29 December 2026:

| | Takes a key | "Allow": how it says who it is | Who can add a server of their own |
|---|---|---|---|
| [ChatGPT](https://developers.openai.com/plugins/build/auth) | No | A fixed public address, registering itself, or details typed in | On the web. OpenAI's [help page](https://help.openai.com/en/articles/12584461-developer-mode-and-full-mcp-apps-in-chatgpt) names only Business, Enterprise and Edu |
| [Claude](https://claude.com/docs/connectors/building/authentication) | Yes | The same three | Every plan |
| [Mistral's assistant](https://docs.mistral.ai/vibe/work/web/connectors/mcp-connectors) | Yes | Registering itself | The account's administrator |

So **someone with a private ChatGPT account may not be able to use this yet**. For everyone to find
Householdr in ChatGPT, OpenAI has to review it and list it, which needs a public site.

The [MCP specification](https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization)
in force, 2026-07-28, asks for: two public documents that say where to go; a code with PKCE; return
addresses that match exactly; tokens meant for this server only; and, for apps without a secret, a
renewal token that changes each time. Registering itself is deprecated. The address that replaces it
points to a document about the app.

## Decision

### 1. A connection is an access key that you never see

Pressing "Allow" makes a **connection**. Every rule of ADR-0025 §2 to §4 for a key holds for it, unless
this ADR says otherwise:

- The same reach: your own tasks, only reading, unless you choose that it may also mark them done and undo
  that. It works on `/mcp` only, not on the API.
- For the same people: 18 or older, looked at on every request.
- It ends wherever a key ends, and after a year at most. It is looked up on every request, so once ended,
  the next request is refused.
- The same security e-mail, and the same notice on every signed-in device until it was seen there.
- It stands in the same list on the security page, under the assistant's name, with a button to end it. It
  counts for the same 5, the same limit on making them and the same 300 requests an hour.

Each assistant has at most one connection to an account: allowing it again replaces the one before.

### 2. Only assistants that we know

- The code has a **list of assistants**: for each its name, its company, the public address it identifies
  itself with and its return address. It starts with **ChatGPT** and **Claude**, in the versions on their
  own sites. The list changes by pull request, like the push services (ADR-0017 §6).
- Both addresses have to match exactly. For anything else our page says that this app can't connect, and
  leads nowhere else.
- **No app can register itself, and our server fetches nothing.** We read an assistant's public document
  when we add it to the list, not when someone connects. The specification suggests fetching it and allows
  rules of our own about whom to trust, so this difference is deliberate.
- Every other tool keeps using a key, Mistral's assistant and **Claude Code** included. Claude Code has an
  address of its own, and a return address on the person's own computer.

### 3. The page

The assistant opens our page. Whoever isn't signed in signs in first, and comes back to it.

> **Allow ChatGPT to see your tasks?**
>
> Only allow this if you just started it yourself in ChatGPT.
>
> You are signed in as robin@example.org. Your household: Ash Lane. *Sign out and use another account*
>
> **What ChatGPT gets**
> - the names of your own tasks of this week and the next, and when they can be done
> - the names of your households
>
> That is for every household you're in, also ones you join later.
>
> ChatGPT doesn't get other people's tasks, points or balances, and it can't change your account. But the
> name of one of your tasks can have someone's name in it.
>
> ☐ ChatGPT may also mark my tasks as done and undo that
>
> Without this, ChatGPT can only read them. With this, it also sees which ones you've done.
>
> **What you agree to**
>
> OpenAI, the American company behind ChatGPT, can read these tasks and may store them. Your data can go to
> the United States and may be less well protected there than in Europe. We have no contract with OpenAI.
>
> *What it may do with them, and that it can get things wrong*
>
> The connection works for a year at most. You can end it at any time on your security page. End it in
> ChatGPT too, as ending it there may not reach us. What OpenAI already has can stay there.
>
> *Confirm it's you: your password, or a passkey*
>
> **I agree, allow** · **Use a passkey instead** · **Don't allow**

- It says which address you go back to, how long the connection works and where to end it. It has the same
  text about the company, storing and mistakes as the page for a key (ADR-0025 §3). Whoever allows it,
  with the button or with a passkey, **agrees** to that. Nothing before those buttons agrees to anything.
- The box starts empty. With it empty, the assistant doesn't get the tools that change something.
- **Allow always takes a factor**: a passkey, or the password, with a code while two-factor is on, as for
  changing how you sign in (ADR-0028 §3). It waits during the 7 days after a recovery.
- For a child's account the page says that this is for adults, without the button. During those 7 days, and
  for someone with five keys and connections, it says why too, before it asks for anything.
- **Don't allow** goes back to the assistant, which gets nothing.
- Only a sign-in that was started from this page comes back to it. A cookie keeps for that what the assistant
  asked, for 10 minutes at most, and goes once it was used.
- **Allow approves what the page shows.** The form carries the whole request, and the server checks all of it
  again, also when two requests are open at once.
- Disconnecting inside the assistant may not tell us. The security page says to end it there too.

### 4. Codes and tokens

- **"Allow" makes the connection**, with a **code** for the assistant that works once, for a minute, with PKCE
  (`S256` only). The e-mail, the notice and the year start then too. A code that wasn't used in time ends the
  connection, and so does one that is used again.
- The assistant exchanges the code for a **token** that works for an hour, and a **renewal token** that changes
  at each use. Exchanging and renewing change the connection that is there and never make one. Each time we
  look again whether the account is an adult's, isn't suspended and doesn't wait after a recovery, and whether
  the flags are on.
- A renewal that comes twice within 30 seconds gets the same answer, as long as the new renewal token wasn't
  used. Any other use of an old renewal token ends the connection. A repeat makes nothing last longer.
- **Every answer to the assistant names us** (`iss`), "Don't allow" and errors included, and the documents of §5 say
  that it does. ChatGPT then always uses the same return address, which the list of §2 needs.
- All are random and stored only as a **hash** (SEC-7), but for the 30 seconds above (Consequences). Each
  belongs to one connection, one assistant and `/mcp`. What ends the connection ends them all, a code that
  wasn't used yet included.
- Assistants on the list have no secret with us, and the documents of §5 say so.
- There is nothing else: no other kinds of grant, no sign-in with Householdr, no profile or e-mail address
  for the assistant.

### 5. What opens

Four addresses, all behind a release flag of their own, off by default. While the flag of the access keys
is off, they are off too.

| Address | For |
|---|---|
| Two documents under `/.well-known/` | Where to connect, as the specification asks. The `401` of `/mcp` names the first |
| The page of §3 | A signed-in person |
| The address that gives tokens | The assistant's server. Looks at no cookies, is never cached, and has limits of its own |

Requests for tokens come from the companies' own servers, so many people share an address. We count them **per
connection**, and those that belong to none separately, never per IP address. The general limit of the proxy
(ADR-0031) has to leave room for them, on `/mcp` too. The self-hosting guide says so.

Two rules of ADR-0017 §4 get an exception, each for one address:

- The address for tokens takes a form **without an origin**, since it comes from a server and not a browser.
  SvelteKit's own check stays on for every request and has no setting for one address. So where the app
  already sees each request first, for its security headers, it gives this one another content type, which
  SvelteKit doesn't take for a form. That happens only for a `POST` to exactly this address, a form, with no
  `Origin` at all, and its cookies are taken off first. The address refuses every request that has an
  `Origin`, whatever its type.
- On the page of §3, `form-action` also allows the return address of the assistant that is asking.

### 6. Written by us, on top of the access keys

This part is **our own code**, not the library's. That goes against the line of ADR-0008 §8, that nothing of
signing in is written by hand, and OpenAI advises against it too. Why we do it here:

- It signs nobody in. The most it can give is what a key gives.
- It is one row more or less in the table of the keys. The library keeps its own tables, beside everything
  that already ends a key. Each of those places would have to end both, also those we add later.
- What it needs we already have and test: random secrets kept as a hash, codes that work once, limits, and
  confirming it's you.
- With the list of §2, most of what the library does isn't needed.

What it costs: mistakes here are ours to find, and no one else tests this code. So it is held to every
requirement of the checklist's chapter on OAuth (ASVS 5.0, V10, level 2), with a test for each and a security
review of its own before the flag goes on. The 30 seconds of §4 are the one place where we knowingly differ
(10.4.5). **If we ever need more than this ADR has**, such as other apps or signing in with Householdr,
**we take the library.**

## Alternatives considered

- **The library's package, `@better-auth/oauth-provider`, with the rest closed.** The serious alternative.
  At our version, 1.7.31, it does all of §4, can keep its tokens as a hash and end them at once, and leaves
  registering off by default. Its known vulnerabilities are fixed in that version. We open no address
  of the library by itself, so it would open the same four. But it brings close to thirty endpoints and seven
  tables to keep up with, for a sign-in service that any app can use, and a second place where access lives
  (§6). Recognising an assistant by its address takes another package, which fetches documents.
- **Letting assistants register themselves.** Mistral's assistant would work too. But it is deprecated, and
  then anyone can put an app of any name on our page.
- **Fetching the assistant's document,** as the specification suggests. Then every assistant works by itself,
  but our server makes a request to an address that a stranger names (ADR-0025, Alternatives).
- **A list that the operator sets.** One more setting to get wrong. A list in the code is reviewed and tested,
  and it is how the push services are done (ADR-0017 §6).
- **One token for a year, without renewing.** Simpler, but the specification asks for short ones, and OpenAI
  asks for renewal tokens.
- **Leaving it.** Claude and Mistral's assistant work with a key. Only ChatGPT stays out.

## Consequences

- No new dependency, one migration. Self-hosted instances get it too, if the assistant can reach them.
- **New personal data** (ADR-0012 §2): which assistant, your choice, the day, and the hashes with until when
  they work. That shows when the assistant last renewed. It is used for nothing else, shown to nobody, and
  replaced at each renewal. For 30 seconds the last answer is kept too, encrypted, so that only who has the old
  renewal token can read it. *Download my data* lists the connections. The cookie of §3 joins the short-lived
  ones.
- ADR-0012 §8 and the privacy policy name OpenAI and Anthropic, as companies that someone chooses. The policy
  has to say so before the flag goes on.
- If an assistant changes its addresses, connecting it stops until we release a new list.
- An assistant that finds out by itself how to connect may now choose "Allow" where it took a key. Before the
  flag goes on, ChatGPT, Claude and Mistral's assistant are each tried for real, on a test site that they can
  reach.
- **To try with ChatGPT and Claude, before the flag goes on:**
  - with two accounts: the assistant ties the answer to whoever started it. An assistant that doesn't is not
    switched on;
  - our page in a small window of its own, and in the assistant's app on a phone;
  - more than an hour of use, with two conversations at once;
  - the assistant's return page loaded twice;
  - "Don't allow", and ending a connection and allowing it again;
  - an access key that was already in use there still works.
- Pull requests:

  | | What | Size |
  |---|---|---|
  | 1 | Connections, codes and tokens, and everywhere they end (§1, §4) | Large |
  | 2 | The four addresses, with the exception for the form (§5) | Medium |
  | 3 | The page, and coming back to it after signing in (§3) | Large |
  | 4 | The security page, e-mail, notice, export and policy texts, in every language | Medium |

## Open questions

1. **Build it now, or once Householdr is public?** With a private ChatGPT account it may not work before
   OpenAI lists us, and Claude already works with a key. Advice: look first. On chatgpt.com, under Plugins
   and the plus button, is there "Add custom MCP server"? If so, build it now. If not, wait until the site
   is public.
2. **May we write this part ourselves,** instead of using a ready-made one? Advice: yes. It is small, and
   everything that ends a key then ends a connection too. It does need an extra careful check.
3. **Only ChatGPT and Claude to begin with?** Any other assistant has to be added by us first, and can use a
   key until then. Advice: yes. Then no unknown app can ever ask for someone's tasks on our page.
