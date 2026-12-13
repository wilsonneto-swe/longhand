# Security

Longhand runs code on your machine (language servers, debuggers, terminals and the programs you start), and coding
agents you connect act through it. If you find a security problem, please report it privately, so that it can be
fixed before it is public.

## Reporting a vulnerability

Use GitHub's private vulnerability reporting: on the repository's **Security** tab, choose **Report a
vulnerability**. Say what you did and what happened and, if you can, include the smallest file or steps that show
it. The answer comes there.

Please don't open a public issue for a security problem.

## What counts

- Something in a file (a Markdown file, a drawing, an `.http` file, a project's `longhand.json`) that runs code or
  reads files when you open or preview it.
- A way for a program other than an agent you connected to reach Longhand's agent connection (its local socket, or
  the WebSocket Claude Code uses).
- Database passwords leaving Longhand's encrypted store, or reaching an agent.
- Longhand going online for something you didn't ask for.

## Supported versions

Fixes go into the latest release.
