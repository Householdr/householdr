# Your tasks in your own tools

Every Householdr instance has a small API, with which a tool of yours can read your own tasks, mark them
done and undo that: a screen in the kitchen, a script, or an assistant. It never shows other members'
tasks, points or balances. What it does and why is in
[ADR-0025](adr/0025-public-api-and-connected-apps.md).

It sits behind the release flag `access-keys`, which is off by default. While it is off, the requests
below get `404`.

## An access key

On the security page, under "Access keys", someone of 18 or older makes a key for each tool. It is shown
once. It only reads, unless you choose that it may also mark tasks done and undo that.

Send it with every request:

```http
Authorization: Bearer YOUR-KEY
```

- Whoever has the key can do the same as your tool, so store it as you store a password. Never put it in an
  address or in a file that you share.
- A key works for a year at most. It ends sooner when you end it, and when the security page says so, such
  as after a new password.
- Browsers refuse requests from another website's page: call the API from a server, an app or a script.

## Reading your tasks

```sh
curl -H "Authorization: Bearer $KEY" https://householdr.example.org/api/v1/tasks
```

```json
{
  "tasks": [
    {
      "id": "0b8f6f0e-6f0c-4c52-9a51-0d2f6f0c7a11",
      "name": "Vacuum",
      "household": "Ash Lane",
      "firstDay": "2026-10-12",
      "lastDay": "2026-10-18",
      "done": false
    },
    {
      "id": "5d1c2a3b-7e44-4f0a-8c1d-3b9a6e2f4c55",
      "name": "Cook dinner",
      "household": "Ash Lane",
      "start": "2026-10-14T17:00:00+02:00",
      "end": "2026-10-14T18:30:00+02:00",
      "done": true
    }
  ]
}
```

These are your own tasks in the published plans of this week and the next, in every household you belong
to, in no particular order.

| Field | What it is |
|---|---|
| `id` | Names the task in the requests below. A swap or a new plan can give a task another one, so read the list again rather than keeping it |
| `name` | In your account's language, if the task comes from the catalogue |
| `household` | The household's name |
| `firstDay`, `lastDay` | The days on which it can be done, both included |
| `start`, `end` | Instead of those, for a task at set times: from when until when, with the offset of the household's time zone |
| `done` | Whether you did it. Only for a key that may mark tasks done, which doesn't get the tasks that someone else did for you |

## Marking one done, and undoing that

```sh
curl -X PUT -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" https://householdr.example.org/api/v1/tasks/ID/done
curl -X DELETE -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" https://householdr.example.org/api/v1/tasks/ID/done
```

Send that `Content-Type`, without a body: without it, the app takes the request for a form of another
website, and refuses it with a `403` in plain text, without a code, before it looks at anything else.
Both answer `204` without content, also when there was nothing left to change. Marking it is the same as
your tap in the app. Undoing works in the week of its plan, for what you did alone and logged yourself.

## Errors

An error has a code, `{ "error": "not-found" }`:

| Status | Code | Why |
|---|---|---|
| `401` | `unknown-key` | There is no key, or it doesn't work, or not any more |
| `403` | `read-only` | The key only reads |
| `404` | `not-found` | It isn't one of your tasks, or not any more |
| `409` | `not-this-week` | Its week hasn't begun |
| `409` | `not-alone` | Someone did it with you or logged it for you: undo it in the app |
| `409` | `week-over` | The week of its plan is over |
| `429` | `too-many-requests` | The key made more than 300 requests in an hour: wait, then ask less often |

A tool that asks once a minute stays well below that limit. Your instance's proxy can have a limit of its
own.

## AI assistants

An assistant doesn't need the requests above: it connects to `https://householdr.example.org/mcp`, an MCP
server ([ADR-0026](adr/0026-mcp-server.md)) over Streamable HTTP. Choose an assistant that lets you add a
server of your own and send it a key as a bearer token. It then has three tools: `my_tasks`, and for a key
that may mark tasks done also `mark_done` and `undo`. Every request counts for the limit above.

ChatGPT and Claude, in the versions on their own sites, can connect without a key
([ADR-0053](adr/0053-connect-an-assistant-with-allow.md)). Add the same address there and leave out the
key: the assistant opens a page of the instance, where you allow it. It works for a year at most, only on
`/mcp`, and is listed with your keys on the security page. Every other tool needs a key. The assistant has to
be able to reach the instance over the internet.

Besides the errors above, it answers `403` with `other-origin` to the page of another website, and `400`
with `one-at-a-time` to several calls in one request.

## Changes

Within `v1`, fields, codes and requests can be added, so ignore what you don't know. Anything that would
break a tool comes as a new version.
