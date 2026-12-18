# Change Log

- All notable changes to this project are documented in this file.
- The format is based on [Keep a Changelog](https://keepachangelog.com/).
- This project adheres to [Semantic Versioning](https://semver.org/).

## Version 1.6.0 - 2026-12-18

### Added

- `weeks_between` is added to the function allowlist of the `query` tool.
- In CQL format, function names are case-insensitive, so `ToLower` and `countDistinct` work.
- The CQN format accepts the pseudo variables `$user.id`, `$locale`, `$now`, `$at` and `$search` in columns and `where`, like the CQL format.

### Changed

- The `query` tool validates queries more strictly, in both CQL and CQN format:
  - Subqueries are refused. Use path expressions (`author.name`) or `exists` with an infix filter instead.
  - Joins and unions are refused before execution instead of failing in application services.
  - Queries must target a single entity of the service, also with an infix filter or a path. References must resolve within the service; unresolvable references are refused upfront instead of failing in the database.
  - Associations to entities the service doesn't expose, or hides with `@cds.api.ignore`, can only be used for their foreign keys, including in inline projections, infix filters and wildcards.
  - Column aliases can be used in `ORDER BY`, `GROUP BY` and `HAVING` as single names, also implicit ones like `count` for `count(*)` and `author_name` for `author.name`. Paths always start with an element.
  - Source-alias wildcards and inline projections (`SELECT b.* FROM Books as b`, `b.{ ID, title }`) are refused. Use an unqualified `*` or explicit column paths such as `b.ID` and `b.title`.
  - Symbolic enum literals such as `#open` are refused. Use the enum's stored string or numeric value instead.
  - `LIMIT` and `OFFSET` must be non-negative integer literals.
  - Aliases starting with `$` are refused. Only the pseudo variables `$user.id`, `$locale`, `$now`, `$at` and `$search` can be used; `$user.locale`, `$user.tenant`, `$user.roles` and `$user.attr` are refused.
  - Mixins, unknown expression tokens, malformed parameters and cast types other than built-in types are refused, and expressions can be nested at most 64 levels deep.
- Expanding an association requires read access to its target entity. Paths and inline projections (`author.name`, `author.{ name }`) are not restricted, consistent with OData.

### Fixed

- An entity or action with both `@requires` and `@restrict` is only available if both grant access.
- Elements annotated with `@cds.api.ignore` are refused in every clause of the `query` tool, and wildcards (`*` or no columns) leave them out. Before, only the CQN format's columns and `where` refused them.

## Version 1.5.0 - 2026-09-17

### Changed

- Skip `describe` tool when `per_action_tool` is enabled and the service exposes only actions/functions (no entities)

### Fixed

- Server card `$schema` pointed to an SAP-internal host; it now references the public CPA schema location
- When starting two servers simultaneously, autowire corrupted OpenCode and Claude configs
- Streamlined the output of the `describe` tool to focus on relevant entity and action details
- Fixed the output of `describe` tool to correctly handle dangling associations as struct of foreign keys.
- Target entities of `Composition` relationships were erroneously skipped, now they are correctly served by MCP tools.
- CodeLists entities marked as `@cds.autoexpose` and `@cds.autoexposed` were erroneously served via MCP tools, now correctly skipped.
- Compiler-generated `.drafts` and `.texts` entities were erroneously exposed via MCP. They are skipped now, as intended.
- Consider the prefix in the `query` tool description
- `query` tool resolves unqualified entity names in CQL (e.g. `SELECT from User` instead of `SELECT from TsService.User`)
- `query` tool returns a clear error when a `SELECT` statement is missing its `FROM` clause
- Updated `query` tool description to more consistently use `describe` for element names

## Version 1.4.3 - 2026-08-14

### Fixed

- Correctly access target name when executing generic read CQL with infix filters

## Version 1.4.2 - 2026-08-13

### Fixed

- Use `format: cql` as default if the `cds.mcp.format` option is not applied
- Entities from MCP-enabled services are not shown on index page
- Entity `@requires` and action `@restrict` annotations are now respected when filtering tool context

### Removed

- Removed the `toon_format` flag, toon is now always the output format

## Version 1.4.1 - 2026-08-07

### Changed

- Clarified server instructions and `query` tool description to emphasize using `describe` before querying
- `query` tool response no longer echoes the executed CQL string

## Version 1.4.0 - 2026-08-03

### Changed

- Migrated from `@modelcontextprotocol/sdk` to the new split packages `@modelcontextprotocol/server` and `@modelcontextprotocol/node` (SDK 2.0.0)
- Default mode for the `query` tool changed to CQL

### Fixed

- Set tool prefix as optional parameter

## Version 1.3.0 - 2026-07-31

### Changed

- Renamed the `call_action` tool to `call`
- `cds.mcp.prefix` now creates a prefix from the full service name
- Experimental SQL input for the `query` tool changed to CQL

## Version 1.2.0 - 2026-07-21

### Added

- Experimental SQL input for the `query` tool

## Version 1.1.1 - 2026-07-08

### Fixed

- Errors with details from actions are now properly returned
- CDS 10 compatibility

## Version 1.1.0 - 2026-06-16

### Added

- Optional `log` option `lib/tools.js` to route tool-execution and registration logs through a custom `cds.log` instance
- Optional tool name prefix (via `cds.mcp.prefix: true`) to avoid possible collisions when clients connect to multiple CAP MCP servers

## Version 1.0.4 - 2026-06-15

### Added

- Allow CDS session variables `$now`, `$user`, `$user.id`, `$user.locale`, `$user.tenant` in where clauses

### Fixed

- Resolving of many action parameters in `describe` output
- Resolving of complex type action parameters in `describe` output

## Version 1.0.3 - 2026-06-11

### Removed

- Hard-coded log level for sql and cds

## Version 1.0.2 - 2026-06-10

### Added

- Support `@mcp.instructions` annotation to customize MCP server instructions per service
- `offset` parameter to the `query` tool for stable pagination (CQN `limit.offset`)
- Support for CDS 8
- Portable standard functions in expressions for strings, numbers, date/time
- Arithmetic operators (`+`, `-`, `*`, `/`) and computed columns via `{ xpr: [...], as: "alias" }`
- `is null` / `is not null`, `not in`, `not like`, `exists` / `not exists` keywords in where clauses
- Infix filters on ref segments for filtered association navigation (e.g., `books[stock > 100]`)
- `having` clause for filtering grouped results
- `search` clause for full-text search across multiple fields
- Support in per-action tool schemas and describe output: `enum`, `@assert.range`, `@assert.format`, `@mandatory`
- Support for `{ ref: [...], as: "alias" }` in select clause for explicit path expressions with optional alias
- Support for `{ ref: [...], expand: [...] }` in select clause for expanding to-many associations as nested arrays
- Wildcard expand support (`"*"`) to expand all fields of an association
- Auto-detect JSON vs SSE response format from the client's `Accept` header

### Changed

- Adjust MCP server card generation to allow URI reference
- Rely on runtime behaviour for `@cds.query.limit`
- Log output now uses multi-line formatting with colored values for better readability
- Moved feature flags from `cds.features` to `cds.mcp` namespace
