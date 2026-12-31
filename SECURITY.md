# Security Policy

## Supported Versions

PinPoint is a single-deployment production web application, not a versioned library. Only the latest `main` deployment running in live production is supported for security fixes.

## Reporting a Vulnerability

**Never open a public GitHub Issue, Pull Request, or Discussion to report a security vulnerability.**

Please report vulnerabilities privately through GitHub Private Vulnerability Reporting:

- **[Report a security vulnerability privately](https://github.com/advacar-dev/PinPoint/security/advisories/new)**

When reporting, please include:

- The affected route, endpoint, or component
- Clear reproduction steps or a minimal proof of concept
- Expected security impact

PinPoint is maintained by a solo maintainer. You can expect an initial acknowledgment within **7 days**, and we ask for coordinated disclosure until a fix has been deployed to production.

## Out of Scope

- Do **not** run automated vulnerability scanners, load/DDoS tests, or live probing against production (`pinpoint.austinpinballcollective.org`).
- Do **not** test or probe third-party upstream services used by PinPoint (`pinballmap.com`, Supabase, Vercel).
- For hands-on security research or reproduction, run a local instance with `pnpm run dev:lite` instead of targeting production.
