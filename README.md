[![REUSE status](https://api.reuse.software/badge/github.com/cap-js/mcp)](https://api.reuse.software/info/github.com/cap-js/mcp)

# About this project

This is a protocol adapter for the [Model Context Protocol](https://modelcontextprotocol.io/docs/2026-07-28/getting-started/intro) to expose CAP services for agent consumption. For more information, check the official [documentation](https://cap.cloud.sap/docs/guides/protocols/mcp).

> [!IMPORTANT]
> **SAP API Policy Applies**
>
> The [SAP API Policy](https://help.sap.com/doc/sap-api-policy) remains applicable even when exposing data via MCP. Before exposing any SAP service or data through an MCP endpoint, ensure your use case complies with the SAP API Policy and any applicable licensing terms.

## Feature Flags

All configuration lives under `cds.mcp` in your `package.json`:

```json
{
  "cds": {
    "mcp": {
      "per_action_tool": false,
      "prefix": false,
      "format": "cql"
    }
  }
}
```

| Flag              | Default | Description                                                                                                                                                         |
| ----------------- | ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `per_action_tool` | `false` | Expose each action/function as its own dedicated tool instead of the generic `call` tool.                                                                           |
| `prefix`          | `false` | Prefix tool names with the service name to avoid collisions when a MCP client connects to multiple MCP servers (e.g. `CatalogService-query`, `AdminService-query`). |
| `format`          | `"cql"` | Change the `query` input format. `"cqn"` uses structured CQN input. `"cql"` uses CQL `SELECT` statement                                                             |

For all other configuration options, refer to the official [documentation](https://cap.cloud.sap/docs/guides/protocols/mcp).

## Custom Server Instructions

You can customize the MCP server instructions sent to agents during initialization using the `@mcp.instructions` annotation:

```cds
annotate MyService with @mcp.instructions: 'Use describe to explore the product catalog. Use query to search products by name or category.';
```

If not set, a default instruction is used. The annotation also supports i18n references (`{i18n>key}`).

## Support, Feedback, Contributing

This project is open to feature requests/suggestions, bug reports etc. via [GitHub issues](https://github.com/cap-js/mcp/issues). Contribution and feedback are encouraged and always welcome. For more information about how to contribute, the project structure, as well as additional contribution information, see our [Contribution Guidelines](CONTRIBUTING.md).

## Security / Disclosure

If you find any bug that may be a security problem, please follow the instructions found [in our security policy](https://github.com/cap-js/mcp/security/policy) on how to report it. Please do not create GitHub issues for security-related doubts or problems.

## Code of Conduct

We as members, contributors, and leaders pledge to make participation in our community a harassment-free experience for everyone. By participating in this project, you agree to abide by its [Code of Conduct](https://github.com/cap-js/.github/blob/main/CODE_OF_CONDUCT.md) at all times.

## Licensing

Copyright 2026 SAP SE or an SAP affiliate company and cap-js/mcp contributors. Please see our [LICENSE](./LICENSES/Apache-2.0.txt) for copyright and license information. Detailed information including third-party components and their licensing/copyright information is available [via the REUSE tool](https://api.reuse.software/info/github.com/cap-js/mcp).

## MCP Apps

MCP Apps hosts can render query results as an interactive list and show custom interfaces
for actions/functions. This is enabled by default; set `cds.mcp.apps` to `false` to disable it.
The query view supports sorting, filtering loaded rows, local pagination, and inspecting
nested values. It displays both the loaded row count and the total reported by CAP;
pagination does not fetch additional records. Existing query limits still apply.

### Add an action app

Place a **self-contained HTML document** at:

```text
app/mcp/<fully-qualified CDS service name>/<action or function name>/index.html
```

For example, `app/mcp/CatalogService/previewBook/index.html`. Names are case-sensitive;
use the CDS service name, not its URL path, slug, or MCP tool prefix. The configured
`cds.folders.app` is respected. Only unbound actions/functions exposed to the current
user are discovered. Resources are served through MCP `resources/list` and
`resources/read` as `text/html;profile=mcp-app`, with `ui://` URIs linked through tool
`_meta.ui.resourceUri`. Escaping the app root through symlinks is rejected.

App-backed actions get individual tools even when `per_action_tool` is false. Invoke
these individual tools to open their apps; the generic `call` tool remains available
but has no action-specific UI. With `per_action_tool: true`, existing individual tools
receive UI metadata. Tool prefixes work in either mode. Avoid action names that collide
with the generated `query`, `describe`, or `call` tools. Compiled server cards include
the same app metadata when the app files are present during compilation.

Inline your CSS, JavaScript, and images (data URLs or inline SVG). Sibling files are
**not** automatically served or bundled, and relative URLs do not resolve against the
app directory. Build framework apps to a single `index.html` before starting CAP.
The default resource CSP allows no external connections or asset domains. Do not put
secrets in app files: CAP may also serve the app directory as ordinary static content.
Include the `app/mcp` directory in your deployment artifact.

The plugin injects a small MCP Apps runtime before your
scripts; no CDN or frontend build is required for plain HTML apps:

```html
<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>My action</title>
  </head>
  <body>
    <pre id="result">Loading…</pre>
    <script>
      capMcp.onresult((result) => {
        document.getElementById('result').textContent = result.isError
          ? 'The action failed.'
          : JSON.stringify(result.structuredContent.result, null, 2)
      })
    </script>
  </body>
</html>
```

- `capMcp.onresult(callback)` receives the full MCP tool result, including errors, and
  returns an unsubscribe function. Query data is at `structuredContent.data`; action
  data is at `structuredContent.result`.
- `await capMcp.callAction('submitOrder', { book: 201, quantity: 1 })` calls an authorized
  action in the same service through the host, handles prefixes and either tool mode,
  throws on tool errors, and returns the action's structured result. Calls retain the
  normal CAP authorization and validation; the host may request user approval.
- `capMcp.app.callServerTool({ name, arguments })` calls a server tool through the host
  and returns the full MCP tool result. Calls wait for initialization automatically.
- `capMcp.app.getHostContext()` returns the current host context. The runtime implements
  the protocol features listed here; it does not expose the full MCP Apps SDK API.
- `capMcp.config.queryTool` is the prefixed query tool name. Use
  `capMcp.app.callServerTool` to run another query with your configured CQL/CQN arguments.

The runtime handles initialization, host theme/style changes, resizing, and cancellation.
It supports MCP Apps protocols `2026-01-26` and `2025-11-21`; requests time out after 60 seconds.
Use `textContent` for values from tools instead of interpolating them into HTML. Tool text
and structured output remain available to clients without Apps support. Because the
transport is stateless, metadata is consistently advertised rather than depending on
remembered initialization capabilities; hosts decide whether to render it.

### Try the bookshop apps

Run `npm run watch:sample`, connect an MCP Apps-capable host to
http://localhost:4004/mcp/catalog, and invoke:

- `query` with `{ "cql": "SELECT from Books { ID, title, author, stock, price }" }`
  for the generic list.
- `previewBook` with `{ "book": 201 }` (or `207`) for **The reading room**: a designed
  cover, the first three preview pages, reading-size controls, price/availability, and
  an **Order one copy** button that calls `submitOrder` with quantity `1`. Orders really
  decrement the sample database stock. Other titles show their cover and description
  with an explicit unavailable-excerpt state. Covers are original decorative designs;
  excerpts are public-domain opening text from Standard Ebooks, repaginated for this UI
  ([Wuthering Heights](https://standardebooks.org/ebooks/emily-bronte/wuthering-heights),
  [Jane Eyre](https://standardebooks.org/ebooks/charlotte-bronte/jane-eyre)).
- `inventoryDashboard` with `{}` for **Stock studio**: live inventory metrics, stock
  bars, search/sort, refresh, and a what-if replenishment planner. Drag the target slider
  to calculate missing copies and retail-value estimates grouped by currency. Planning
  is local and does not place supplier orders.

Sources are under `tests/bookshop/app/mcp/CatalogService/`; sample service definitions
are in `tests/bookshop/srv/mcp-apps.cds`. These examples also work with
`cds.mcp.per_action_tool: true`.

For contributors: `npm run build:apps` regenerates the committed browser runtime
from `lib/apps/runtime-source.mjs`. Run `npx playwright install --with-deps chromium` once, then
`npm run test:apps-browser` to exercise the apps in a browser with a protocol host harness.
