# Security Policy

Thank you for helping keep WACRM Bun and its self-hosted deployments secure.

## Reporting a Vulnerability

**Do not open a public GitHub issue for security bugs.** Public issues are
indexed immediately and expose self-hosted deployments before a fix is ready.

Instead, please report privately via:

- **GitHub Security Advisories** (`Security` → `Advisories` → `Report a vulnerability` on this repository).

Please include:

- A clear description of the issue and its impact.
- Minimal reproduction steps or a proof of concept.
- The commit SHA or release version tested.
- Whether you would like credit in the advisory (default: credited by handle, or anonymous on request).

## What to Expect

- **Acknowledgement:** within 72 hours.
- **Initial assessment:** severity and affected versions within 7 days.
- **Coordinated disclosure:** fixes are shipped as soon as practical proportional to severity.

## Scope

In scope:

- Everything in this repository, including authentication and session handling,
  PostgreSQL RLS policies, AES-256-GCM token encryption, HMAC-SHA256 webhook
  verification, signed media URLs, SSE realtime authorization, `/api/v1`,
  and Docker/setup defaults.

Out of scope:

- Vulnerabilities in upstream dependencies (Bun, Next.js, PostgreSQL, etc.) —
  report those to their respective maintainers; we will bump versions promptly.
- Issues requiring a pre-compromised host or leaked `ENCRYPTION_KEY` / `AUTH_SECRET`
  unless they expand blast radius beyond the initial compromise.
- Third-party customizations added in private forks.

## Safe Harbor

Good-faith security research that avoids data destruction, privacy violations,
and service disruption, and follows coordinated disclosure, is authorized.
