# Tool calls: the reference

What Suppo sends, what it reads back, and the limits. The libraries ([Laravel](https://github.com/suppo-ir/php/blob/main/docs/laravel.md), [PHP](https://github.com/suppo-ir/php/blob/main/docs/php.md), [Node.js](node.md)) implement all of it; this page is for understanding their behaviour or writing an endpoint without them.

## The request

Suppo calls the tool's endpoint with `POST`, a JSON body, and these headers:

| Header | Value |
| --- | --- |
| `X-Suppo-Signature` | `sha256=` followed by the hex HMAC-SHA256 of `{X-Suppo-Timestamp}.{raw body}`, keyed with your signing secret |
| `X-Suppo-Timestamp` | When the call was sent, in Unix seconds |
| `X-Suppo-Call` | The call's id (also `call_id` in the body) |
| `User-Agent` | `Suppo-Tools/1.0` |

```json
{
  "call_id": "9b1d0f7e-5c1a-4c39-9a51-2f0e0f1d6a11",
  "tool": "get_order",
  "arguments": { "order_number": "A-1043" },
  "customer": { "id": "42" },
  "thread": { "id": "0f1e2d3c-4b5a-4697-8877-665544332211", "channel": "widget" },
  "sent_at": "2026-12-03T10:00:00+00:00"
}
```

| Field | Holds |
| --- | --- |
| `tool` | The tool's name. All tools can share one endpoint and be told apart by it. |
| `arguments` | What the model took from the conversation, already checked against the tool's parameters: undeclared ones never arrive. |
| `customer` | `{"id": …}`: your own id for the user, as you vouched for them ([who the customer is](#who-the-customer-is)). `null` when no user was vouched for. |
| `thread` | The conversation: `id` and `channel` (`widget`, `api`, `playground`, `telegram`, …). `null` for a test call from the tool editor. |

**Checking it.** Compute the HMAC over the raw body bytes as received (parsing and re-serializing the JSON changes them), compare in constant time, and refuse a timestamp more than 5 minutes from your clock. Refuse a `call_id` you already answered: it is the same signed request sent again. The libraries do all of this before your handler runs.

## Your reply

| You reply | The assistant sees |
| --- | --- |
| `2xx` with a JSON object | That JSON, its first 4000 characters. |
| `4xx` with `{"error": "…", "message": "…"}` | The error and message, so it can tell the customer, for example, that there is no such order. |
| Anything else: other statuses, a body that is not JSON, more than 64 KB, slower than the tool's timeout | "Unavailable": it says it could not check. |

Return only what the assistant needs, ready to show: prices and dates written the way your site writes them, no internal ids, nothing about other users, no secrets. Keep it under 4 KB.

### What the libraries reply

| Case | Status | `error` |
| --- | --- | --- |
| Your handler returned data | 200 | (your data; a list is sent as `{"items": [...]}`, a single value as `{"result": …}`) |
| Your handler threw a tool error | its 4xx | your code, such as `not_found` |
| Signature wrong, or timestamp older than 5 minutes | 401 | `invalid_signature` |
| Body is not a tool call | 400 | `invalid_request` |
| Call already answered | 409 | `duplicate_call` |
| No tool by that name on this endpoint | 404 | `unknown_tool` |
| The tool needs a user and none was vouched for | 403 | `not_signed_in` |
| Your handler failed in any other way | 500 | `server_error` (details go to your error reporting, not to Suppo) |

Tool errors the libraries name: `not_found` (404), `not_signed_in` (403), `forbidden` (403), `invalid_arguments` (422). Any other code with a 4xx status works too.

## Defining a tool

| Field | Meaning |
| --- | --- |
| `name` | What the model calls it: 2–64 characters of `a-z`, `0-9`, `_`, starting with a letter. Unique in the workspace. |
| `label` | What the customer sees while it runs, like "Checking your order". At most 80 characters. |
| `description` | For the model: what the tool returns and for which questions. At most 1000 characters. The model decides when to call the tool from this alone. |
| `parameters` | What the model takes from the conversation ([below](#parameters)). |
| `endpoint` | Where calls go. The libraries fill in your shared endpoint. |
| `requires_identity` | Default `true`: called only for a user you vouched for. Turn it off for tools that read no one's own data, such as stock. |
| `timeout_ms` | 1000–10000, default 5000. |
| `is_active` | Default `true`. An inactive tool is kept but never called. |

Weak and better descriptions:

| Weak | Better |
| --- | --- |
| Order | Status, items, and tracking code of one of the user's orders. For questions about an order, its delivery, or its parcel. |
| Subscription info | The user's current plan, renewal date, and payment method. For questions about renewing, paying for, or upgrading the subscription. |

### Parameters

- At most 10, each named with up to 40 characters of `a-z`, `0-9`, `_`, starting with a letter.
- Types: `string`, `integer`, `number`, `boolean`. No nested objects or arrays.
- Each has a description for the model and can be required.
- Strings can list allowed values (`enum`, up to 50) and a `maxLength` (up to 500); numbers a `minimum` and `maximum`.

Never make the user's id a parameter: the model fills parameters from the conversation, so anyone could type someone else's id. The user arrives separately, in `customer.id`.

### Registering tools

`PUT /api/v1/tools` with an API key sets the workspace's whole set: tools are matched by `name`, created or updated, and **every tool not in the list is deleted**. The libraries' sync commands send all the tools your code defines, so run them from one place (your deploy) and define every tool there. The signing secret is made only in the dashboard.

## Who the customer is

`customer.id` is always an id you gave Suppo, never one the model chose:

| Channel | Where the id comes from |
| --- | --- |
| Chat and question widgets | The identity token your server signs for the signed-in user ([below](#identity-tokens)) |
| Tickets and questions API | `customer.external_id` your server sends |
| Knowledge playground | The user id the owner types to test |
| Telegram | No user: only tools with `requires_identity` off are called |

Still check the arguments against that user: an order number in `arguments` came from the conversation, so answer only when that order is theirs.

## Identity tokens

A short-lived JWT, HS256, signed with your identity secret. Give it to the widget in `data-identity` on the script tag, or with `window.Suppo.identify(token)` after sign-in; `window.Suppo.logout()` on sign-out.

| Claim | |
| --- | --- |
| `sub` | Your id for the user: what tools receive as `customer.id`. Required, at most 191 characters. |
| `exp` | Required, at most 24 hours ahead. An hour is usually enough. |
| `iat` | When it was made. |
| `name`, `email` | Optional, shown to your support team. |

Make tokens on your server only. Anyone with the identity secret can act as any of your users.

## Limits

| | |
| --- | --- |
| Tools per workspace | 20 |
| Parameters per tool | 10 |
| Calls per answer | 5, in at most 3 rounds |
| Timeout per call | 1–10 s, default 5 |
| Reply size | 64 KB |
| Reply the assistant reads | 4000 characters |
| Calls per minute per workspace | 120 |
| Calls kept in the dashboard | 30 days |

## Replacing the signing secret

Suppo signs with a new key from the moment you create it, and your endpoint refuses those calls until it has the key too; meanwhile the assistant says it could not check. Create the key when few customers are chatting, put it in `SUPPO_TOOL_SECRET`, and deploy right away. Replace it whenever it may have leaked.

## When something does not work

| Symptom | Check |
| --- | --- |
| The assistant never calls the tool | The [prerequisites](../README.md#before-you-start); the tool is active; a user is vouched for when it needs one (in the playground, fill in the user id); the description says plainly which questions it is for. |
| Your endpoint answers 401 | The signing secret on your server is the current one; your server's clock is right (more than 5 minutes off fails); nothing before the library parsed the body. |
| The assistant says it could not check | The tool's latest error in the tools list and each failed call in the knowledge page's Calls view; the reply is JSON, under 64 KB, and in time. |
| The tool is refused when registering | The endpoint is `https://` on port 443 with a public domain; names and parameters follow the rules above. |
| The widget's signed-in user is not recognized | The token is signed with the current identity secret, has `sub` and `exp`, and expires within 24 hours. A new identity secret invalidates earlier tokens. |
