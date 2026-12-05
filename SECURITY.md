# Security Policy

## Supported versions

Security fixes are made on the `main` branch only. The live site
(https://charles2ke.github.io/Open-Design-Patterns/) is redeployed from `main`
after every merge, and the packages in `packages/` are built from `main`.

| Version | Supported |
| --- | --- |
| `main` branch and the live site | :white_check_mark: |
| Older commits, forks and copies | :x: |

The code examples illustrate design patterns. They are tested, but they are not
hardened production code, so review them before you reuse them.

## Reporting a vulnerability

Please report vulnerabilities privately. Do not describe them in a public
issue, pull request or discussion.

1. On the repository's **Security** tab, select **Report a vulnerability**
   (https://github.com/charles2ke/Open-Design-Patterns/security/advisories/new).
2. If that option is not available, open an issue that asks for a private
   contact, without any details of the vulnerability.

Include as much of the following as you can:

- the affected part (web app, package, workflow or code example), with file
  paths and the commit;
- steps to reproduce, or a proof of concept;
- the impact you expect.

This project has no dedicated security team, so responses are best effort.
Accepted reports are fixed on `main` and, where appropriate, disclosed in a
GitHub security advisory. Vulnerabilities in third-party dependencies should be
reported to the upstream project; known dependency advisories are tracked with
Dependabot.
