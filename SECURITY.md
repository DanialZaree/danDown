# Security Policy

## Supported Versions

Only the latest release of **danDown** and its accompanying browser extension receive security fixes.

| Version          | Supported |
| ---------------- | --------- |
| Latest (`0.2.x`) | Yes       |
| Older releases   | No        |

## Reporting a Vulnerability

Please **do not** report security vulnerabilities through public GitHub issues.

Instead, report them privately using one of the following methods:

1. **GitHub Security Advisories (Preferred):** Use the [Report a vulnerability](https://github.com/DanialZaree/downdan/security/advisories/new) form on this repository.
2. **Email:** Contact the maintainer via the email listed on the repository commit metadata with `[SECURITY]` in the subject line.

Please include:

- A clear description of the vulnerability and potential impact
- Steps to reproduce or proof-of-concept details
- Affected component (desktop app, Rust backend, local loopback bridge `127.0.0.1:17890`, or browser extension) and OS/version

## Response Timeline

- Acknowledgement within **72 hours**
- Status update or remediation plan within **7 days**
- Coordinated disclosure once a fix is released

## Security Design Notes

- The browser extension bridge binds strictly to loopback (`127.0.0.1:17890`) and never transmits user data or cookies to external servers.
- Release artifacts include `SHA256SUMS.txt` and GitHub build provenance attestations.
