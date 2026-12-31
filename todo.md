# OpenDeploy: what is left

State of 2026-12-31, 13:35. Stopped here on purpose, nothing is half written.

**Goal:** the full interface of the newest Dokploy, with a backend in pure Rust, so that a whole Linux server can be managed from the browser. Every text must be readable for people.

**Where it stands**

| Check | Result |
|---|---|
| Interface | Dokploy v0.32.2 (`web/upstream/VERSION`) |
| Server tests (`cargo test --locked`) | 242 pass, 0 fail, 3 ignored |
| Interface build (`vite build`) | passes |
| Interface test (`tests/ui.mjs`): first owner, main pages, project, passkey sign-in | passes |
| Every page opened once, with its dialogs and menus | no error found |
| Read operations with the same answer as real Dokploy v0.32.2 | 136 of 167 |
| Operations the server does not know | 10, all licence or SSO features, see "Left out on purpose" |

---

## 1. Do first

- [ ] **Stop tracking `dokploy/` as a submodule link.** Git holds only a link to a commit, and there is no `.gitmodules`. Whoever clones the repository gets an empty folder, and `git submodule` commands fail.
  - Run `git rm --cached dokploy`, add `/dokploy/` to `.gitignore`, commit. The folder on this computer stays.
  - `web/scripts/sync-upstream.mjs` still needs a local copy of Dokploy in that folder. The build does not.
- [ ] **Let the GitHub workflows run once.** `tests.yml` and `ui.yml` were rewritten and have never run on GitHub. They start on `main`, on `feature/**` and on pull requests, so a push to `fix/dokploy-v2-ui-parity` alone starts nothing. Open a pull request to `main`.
- [ ] **Publish a release** if there is none yet. Push a tag such as `v0.3.0`, which starts `release.yml`. Without a release `install.sh` builds from source, which needs 4 GB of memory and swap together.
- [ ] **Run these again on the final code.** They passed before the change to v0.32.2:
  - [ ] Docker image: `docker build .`, start it, open the page
  - [ ] `install.sh` on an empty server, a second run on the same server, and a run while port 3000 is taken
  - [ ] MCP server: list the tools, call some that read and some that write, try a key without rights
  - [ ] File manager: upload, download, move, zip and unzip, copy between server and bucket, backup of a folder
  - [ ] Moving everything from Dokploy to OpenDeploy, now from v0.32.2

## 2. Only testable with real accounts or a real server

The code exists. It was tried against stand-ins or not at all.

- [ ] **GitHub App:** connect, list repositories, deploy on push, preview deployment for a branch and for a pull request, comment on the pull request. Previews were never run.
- [ ] **Azure DevOps:** tried only with a fake server. Connect, list, deploy, webhook.
- [ ] **GitLab, Gitea, Bitbucket:** tried only with fake servers. For Bitbucket also a template source.
- [ ] **A real VPS with a public address** (for example Contabo):
  - [ ] Install on an empty VPS
  - [ ] Install beside an existing Dokploy, where port 3000 is taken, then move the projects over
  - [ ] A domain with a real HTTPS certificate from Let's Encrypt
  - [ ] Add a second VPS with the one command from the panel, set it up, deploy an app there
  - [ ] Server security pages on that second VPS: fail2ban, open ports, SSH settings
- [ ] **Notifications, DNS providers, vaults and log providers** with your own accounts, one of each kind that you use.

## 3. Written, but not tried yet

- [ ] High availability with "workers only" switched on. This needs at least 2 worker servers. The rest was tried on 2 servers.
- [ ] SSH settings on a server whose `sshd_config` has no `Include` line.
- [ ] Schedules inside MySQL, MariaDB, MongoDB, Redis and libSQL. Only PostgreSQL was tried.
- [ ] Restoring a database into a Compose service of the type "stack".
- [ ] Encrypted backups: write with OpenDeploy and read with real Dokploy, and the other way round.
- [ ] SSH keys after moving from Dokploy: connect to a server with a key that was moved.
- [ ] Accepting an invitation in the browser: after the button the page should go to the projects. Accepting itself works.
- [ ] Light theme and phone size on all pages. Four pages were looked at in phone size (home, project, server, files) and are fine.

## 4. Readable texts

Done:

- Failures of Docker, Git, SSH, mail and builds first say what they mean and what to do (`src/explain.rs`). The original message follows. The same sentence stands at the end of a failed deployment log.
- Messages that only said "Error updating ..." now also show the reason (`web/overrides/src/lib/toast-reasons.ts`).
- Schedules are shown in words, "At 03:00 AM" instead of `0 3 * * *` (`web/overrides/src/lib/cron-in-words.ts`).
- Missing fields are named in words: "Fill in the current password first."

Left:

- [ ] **First backup on a server looks stuck.** It downloads the rclone image without saying so, which took about 40 seconds. In `src/storage.rs`, function `define`, print a line such as "Downloading the storage tool. This happens once on each server." before `docker pull`. Print it to stderr, because other code reads stdout.
- [ ] Import of a project: several notes are joined with ";" in one message. Show them as a list.
- [ ] Wrong schedule in a form: "Invalid cron expression. Use 5 or 6 fields ..." should show an example in words.
- [ ] Sandbox panel: shows only a bare id. Show the template and the start time as the title.
- [ ] Template "AList": its description has broken characters. They are already broken in the template catalogue itself.
- [ ] Look for more raw texts while using the panel. A new explanation is one entry in the list `CAUSES` in `src/explain.rs`.

## 5. Decisions for you

- [ ] **New databases start at once.** In Dokploy a new database waits until somebody presses Deploy. Keep it, or do as Dokploy does?
- [ ] **Differences in 31 read operations.** The ones looked at are harmless: secrets that OpenDeploy hides on purpose, licence fields, or fields that no page reads. Go through them only if a page shows something wrong.

## Left out on purpose

These belong to Dokploy's separate licence (its `proprietary` folders), so they are not copied and their menus are hidden: SSO and forward auth, custom roles, whitelabel, licence page, impersonation, repository exclusions. Also hidden: S3 access through the role of the machine, because OpenDeploy signs in with keys only.

Never open or copy code from a folder named `proprietary` in `dokploy/`.

---

## How to continue

**Build**

```bash
cd web && bun install && bun run build   # the interface, into web/dist
cd .. && cargo build --release --locked  # puts web/dist into the program
```

Before a commit: `cargo fmt --check` and `cargo test --locked`. GitHub checks both.

**Where things are**

| Path | Content |
|---|---|
| `web/upstream/` | Dokploy's interface, unchanged. Never edit it, the next update overwrites it. |
| `web/overrides/` | Our own versions of single files, and our new pages |
| `web/vite.config.ts` | `BRAND` replaces names, `PATCHES` changes a few lines of upstream files. The build stops when a patch no longer fits. |
| `src/trpc/` | Answers the calls of the interface |
| `src/api*.rs` | Public API, which the MCP server uses too |
| `migrations/` | The same files as in Dokploy, so that both can share a database. Tables of our own are created in `src/migrate.rs`. |

**Update to a newer Dokploy**

1. Update the copy in `dokploy/`, then run `bun run sync` in `web/`.
2. Run `bun run build` and repair each patch that it names.
3. Compare `migrations/` with Dokploy's `apps/dokploy/drizzle/` and take over the new files and the journal.
4. Add new pages to the list `PAGES` in `src/spa.rs`, otherwise their address answers 404.
5. Look for new operations in Dokploy's routers and add them in `src/trpc/`.
