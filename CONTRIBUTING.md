# Contribute to OpenDeploy

Thank you for helping. Everybody is welcome, from any country and with any level of experience. This page shows how
to go from an idea to a merged change.

- [Ways to help](#ways-to-help)
- [Your first pull request in 7 steps](#your-first-pull-request-in-7-steps)
- [Run OpenDeploy on your computer](#run-opendeploy-on-your-computer)
- [Where to change what](#where-to-change-what)
- [Rules for code](#rules-for-code)
- [Check your change](#check-your-change)
- [Open the pull request](#open-the-pull-request)
- [License of your work](#license-of-your-work)

## Ways to help

| You want to | Do this |
| --- | --- |
| Report a bug | [Open a bug report](https://github.com/mh-miyad/OpenDeploy/issues/new?template=bug.yml) |
| Suggest a feature | [Open an idea](https://github.com/mh-miyad/OpenDeploy/issues/new?template=idea.yml) |
| Report a security problem | [Report it in private](https://github.com/mh-miyad/OpenDeploy/security/advisories/new), never in a public issue |
| Fix a typo or a small bug | Send a pull request right away |
| Build something bigger | Open an idea first and wait for an answer, so that you do not work for nothing |
| Find a place to start | Look at the [good first issues](https://github.com/mh-miyad/OpenDeploy/issues?q=is%3Aissue+is%3Aopen+label%3A%22good+first+issue%22) |

Write in English, so that everybody can follow. Simple English is fine.

## Your first pull request in 7 steps

1. Press **Fork** at the top of the [repository](https://github.com/mh-miyad/OpenDeploy). You get your own copy.
2. Download your copy and make a branch. Put your GitHub name in place of `YOUR_NAME`:

   ```sh
   git clone https://github.com/YOUR_NAME/OpenDeploy.git
   cd OpenDeploy
   git remote add upstream https://github.com/mh-miyad/OpenDeploy.git
   git switch -c fix/short-description
   ```

3. [Run OpenDeploy](#run-opendeploy-on-your-computer) and find [the right file](#where-to-change-what).
4. Make your change. Keep it to one topic.
5. [Check it](#check-your-change).
6. Commit and push:

   ```sh
   git add path/of/the/file
   git commit -m "fix: Say what you fixed"
   git push -u origin fix/short-description
   ```

7. GitHub now shows **Compare & pull request**. Press it, fill in the form and send it.

## Run OpenDeploy on your computer

The server part runs on Linux. On Windows use [WSL 2](https://learn.microsoft.com/windows/wsl/install), on a Mac use a
Linux virtual machine. You need about 4 GB of free memory and 10 GB of disk space.

Install these first:

- [Rust](https://rustup.rs), the stable version, and a C compiler (`sudo apt install build-essential` on Ubuntu)
- [Bun](https://bun.sh)
- [Docker](https://docs.docker.com/engine/install/)

Start a database for development:

```sh
docker run -d --name opendeploy-dev-db -p 127.0.0.1:5433:5432 \
  -e POSTGRES_USER=opendeploy -e POSTGRES_PASSWORD=opendeploy postgres:17-alpine
```

Build the interface and start the server. The first build takes some minutes:

```sh
(cd web && bun install --frozen-lockfile && bun run build)
export DATABASE_URL=postgres://opendeploy:opendeploy@127.0.0.1:5433/opendeploy
export BETTER_AUTH_SECRET=only-for-development-0123456789abcdef
export HOST=127.0.0.1 OPENDEPLOY_LEAVE_MACHINE=1
cargo run
```

Open <http://localhost:3000> and create the first account. It is the owner.

**To work on the interface**, leave the server running and open a second terminal. Changes show up at once on
<http://localhost:5173>:

```sh
cd web
bun run dev
```

**To try real deployments**, use a virtual machine or a spare server, never one that you need. OpenDeploy controls
Docker, the firewall and the web server of the machine it runs on. This installs your own build there:

```sh
cargo build --release
sudo OPENDEPLOY_BINARY=target/release/opendeploy bash install.sh
```

## Where to change what

| Part | Files |
| --- | --- |
| Applications, builds, domains, backups and other features | `src/`, one file for each feature, such as `src/apps.rs` or `src/domains.rs` |
| AI models and website chats | `src/agents.rs` and `src/agents/` |
| What the interface asks the server | `src/trpc/` |
| The public API and the MCP server | `src/api*.rs` and `src/mcp.rs` |
| Tables in the database | `src/migrate.rs` |
| Pages and parts of the interface | `web/overrides/src/` |
| Small changes to a page that comes from Dokploy | `PATCHES` in `web/vite.config.ts` |
| Colors, buttons and other looks | `web/src/theme.css` |
| The installer | `install.sh` |
| Tests | at the end of each file in `src/`, and `tests/` for the browser |
| Guide for users | `docs/guide.md` |

Three places are not for editing:

- `web/upstream/` is the interface of Dokploy, unchanged. Put a file with the same path into `web/overrides/` and it is
  used instead.
- `migrations/` comes from Dokploy. New tables belong in `src/migrate.rs`.
- `version` in `Cargo.toml`. A new number on `main` publishes a release, so only the maintainer changes it.

## Rules for code

- One pull request, one topic. Small ones are read and merged sooner.
- Keep it light. OpenDeploy runs on servers with 1 GB of memory, so a new library needs a good reason.
- Write comments only for a "why" that the code cannot show. Do not describe what the code does.
- Add a test when you fix a bug or add a rule.
- Texts in the interface are in short, plain English. An error says what went wrong and what to do.
- Put nothing into a shell command that was not checked or quoted. Never log passwords, keys or tokens.
- Never copy code from a folder called `proprietary` in Dokploy, or from any project whose license forbids it.
- You may use AI tools. You are still the author: understand every line and try it yourself.

## Check your change

GitHub runs the same checks on your pull request. This finds mistakes sooner:

```sh
cargo fmt
cargo clippy --locked --all-targets -- -D warnings
cargo test --locked
```

If you changed the interface:

```sh
cd web
bun run lint
bun run typecheck
bun run build
```

Then try your change in the browser, also on a narrow window.

## Open the pull request

- Begin the title with the kind of change: `feat:`, `fix:`, `perf:`, `docs:` or `chore:`. For example
  `fix: Keep the domain when an application is renamed`.
- Say what changes for the user and how you tested it. Add a picture if something looks different.
- Write `Closes #12` if it solves issue 12.
- Leave **Allow edits by maintainers** on.

What happens next:

1. GitHub tests the change. For your first pull request the maintainer has to start the tests.
2. The maintainer reads it and may ask for changes. Push them to the same branch, and the pull request updates itself.
3. Only the maintainer merges into `main`. Your change is part of the next release, with your name in the history.

If `main` moved on and GitHub reports a conflict:

```sh
git fetch upstream
git merge upstream/main
git push
```

Not every idea fits, and a "no" is never about you. Be kind to each other. Insults and harassment are not accepted here.

## License of your work

OpenDeploy is free under the [AGPL 3.0](LICENSE) with the terms in [NOTICE](NOTICE). XiomTech also sells a
[paid license](https://opendeploy.fyi/docs/license/) to companies, which pays for the work on the free version.

You keep the copyright of your work. By sending a pull request you confirm that

- you wrote the change yourself, or have the right to pass it on, and
- XiomTech may publish it in OpenDeploy for good, under the AGPL 3.0 and also under the paid license, without payment.

If your employer owns what you write, ask them first.
