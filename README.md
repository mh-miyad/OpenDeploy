<p align="center">
  <a href="https://opendeploy.fyi">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="docs/images/banner-dark.webp">
      <img src="docs/images/banner-light.webp" alt="OpenDeploy. A whole cloud in 17 MB: websites, AI models, files and security on your own server.">
    </picture>
  </a>
</p>

<p align="center">
  <a href="https://opendeploy.fyi"><b>Website</b></a>&emsp;
  <a href="https://opendeploy.fyi/docs"><b>Docs</b></a>&emsp;
  <a href="#install"><b>Install</b></a>&emsp;
  <a href="#compared-with-dokploy-and-coolify"><b>Comparison</b></a>&emsp;
  <a href="https://github.com/mh-miyad/OpenDeploy/releases"><b>Releases</b></a>
</p>

<p align="center">
  <a href="https://github.com/mh-miyad/OpenDeploy/releases/latest"><img src="https://img.shields.io/github/v/release/mh-miyad/OpenDeploy?color=3b5bff" alt="Latest release"></a>
  <a href="https://github.com/mh-miyad/OpenDeploy"><img src="https://img.shields.io/github/stars/mh-miyad/OpenDeploy?color=3b5bff" alt="Stars"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-AGPL_3.0-3b5bff" alt="License: AGPL 3.0"></a>
  <img src="https://img.shields.io/badge/written_in-Rust-3b5bff" alt="Written in Rust">
</p>

**A whole cloud in 17 MB.** OpenDeploy puts websites and AI models online on your own server with one click, manages its
files and keeps it safe. It is fast, written in Rust, and needs so little memory that a small 1 GB server is enough. Free
and open source.

<a href="https://opendeploy.fyi/clips/opendeploy.mp4">
  <picture>
    <source media="(prefers-reduced-motion: reduce)" srcset="docs/images/film-still.webp">
    <img src="docs/images/film.webp" alt="A short film: one click starts an AI model, a folder goes online, and OpenDeploy answers almost three times as many requests as Dokploy with 17 MB of memory">
  </picture>
</a>

<p align="center"><a href="https://opendeploy.fyi/clips/opendeploy.mp4">Watch it with sound</a></p>

## Install

On a server with Ubuntu, 1 GB of memory and 20 GB of disk or more:

```sh
curl -fsSLO https://raw.githubusercontent.com/mh-miyad/OpenDeploy/main/install.sh
sudo bash install.sh
```

After about a minute it prints a link. Open it and create your account. Docker, the database, the web server and the
firewall are taken care of.

It also runs on [your own computer](docs/guide.md#on-your-own-computer) with Linux, Windows or Mac, and next to a
Dokploy that is already there.

## What you can do with it

### Run an AI model with one click

OpenDeploy reads the processor, memory and disk of your server and marks the models that fit, from Gemma and Qwen to
what you find on Hugging Face. You get an API that works like the one of OpenAI, and a chat for your website with one
line of code. [AI models](https://opendeploy.fyi/docs/ai-models)

<picture>
  <source media="(prefers-reduced-motion: reduce)" srcset="docs/images/deploy-ai-model-still.webp">
  <img src="docs/images/deploy-ai-model.webp" alt="Choosing an AI model. Every model shows whether it fits the server">
</picture>

### Drop a folder and it is online

Drop a finished site or a whole project. OpenDeploy finds out what it is, builds it and gives it an address. For the
next version, drop the new files on the page of that app. Or connect Git, and every push goes online by itself.
[Put an app online](https://opendeploy.fyi/docs/apps)

<picture>
  <source media="(prefers-reduced-motion: reduce)" srcset="docs/images/drop-a-folder-still.webp">
  <img src="docs/images/drop-a-folder.webp" alt="A folder is dropped on the start page, built and put online">
</picture>

### Move from Dokploy with one button

Install OpenDeploy next to Dokploy and press "Move everything here". Projects, databases, domains and accounts come
along, and your apps keep running. [Move from Dokploy](https://opendeploy.fyi/docs/move)

<picture>
  <source media="(prefers-reduced-motion: reduce)" srcset="docs/images/move-from-dokploy-still.webp">
  <img src="docs/images/move-from-dokploy.webp" alt="Everything of a Dokploy moves to OpenDeploy after one click">
</picture>

### Or just ask Claude

OpenDeploy has an MCP server. Claude, Cursor and VS Code can deploy your apps, read the logs and tell you why
something failed. [MCP server](https://opendeploy.fyi/docs/mcp)

## Compared with Dokploy and Coolify

Both are good panels with years of use behind them, and OpenDeploy is the newcomer. This is where it differs.

| | OpenDeploy | Dokploy | Coolify |
| --- | --- | --- | --- |
| Written in | **Rust** | TypeScript, Node.js | PHP, Laravel |
| Requests per second | **615** | 214 | 152 |
| Memory at rest | **5 MB** | 153 MB | 397 MB |
| Memory under load | **17 MB** | 465 MB | 419 MB |
| Starts in | **0.1 s** | 3.6 s | 7 s |
| Size on the disk | **57 MB** | 928 MB | 609 MB |
| Server it asks for | 1 GB memory, 20 GB disk | [2 GB, 30 GB](https://docs.dokploy.com/docs/core/installation) | [2 GB, 30 GB](https://coolify.io/docs/get-started/installation) |
| AI models | Checks your server, then one click. With an API and a website chat | Templates with Ollama | Ollama with Open WebUI as a ready-made service |
| Databases your code needs | Found, started and connected | You create and connect them | You create and connect them |
| Firewall | Rules in the browser | Shows whether ufw is on | [Set up by hand](https://coolify.io/docs/core/infrastructure/servers/firewall) |

<details>
<summary>How this was measured</summary>

Every panel held 11 projects and was asked for their list, 32 times at once. Measured on 1 January 2027 on a machine
with 12 processor threads and 6 GB of memory, with the published programs: OpenDeploy 0.5.0, Dokploy 0.32.2 and
Coolify 4.7.13. Memory is the panel without its database, as Docker and systemd count it. Size is the program of
OpenDeploy and the Docker images of the others. In the browser a page opens about as fast in OpenDeploy as in Dokploy,
0.46 and 0.49 seconds: what you gain is room on the server. What the others ask for and offer comes from their
documentation, checked on 23 December 2026. If something is wrong or out of date, please open an issue.

</details>

## Everything else a server needs

- **Apps** from GitHub, GitLab, Gitea, Bitbucket or any Git address, from a Docker image or a zip file. Next.js,
  Laravel, Django, Spring Boot, .NET, Go, PHP, Rails, Rust and plain HTML need no Dockerfile. Previews for pull requests
  at GitHub, and one click back to an older version.
- **Docker Compose**, Swarm stacks and hundreds of ready-made templates.
- **Databases:** PostgreSQL, MySQL, MariaDB, MongoDB, Redis and libSQL. Backups to S3 storage on a timetable, with
  restore.
- **Domains** with certificates from Let's Encrypt, a free address until you have your own, DNS records at Cloudflare,
  Route 53, Porkbun, Infomaniak and OVH, and Cloudflare Tunnel for a computer at home.
- **Servers:** updates, firewall, services, files and a terminal in the browser. Add more servers with an IP address and
  password or an SSH key. A message when one is overloaded or gone.
- **People** with rights for each project and service, two-factor sign-in and passkeys.
- **Security from the first minute:** the firewall goes on, addresses that guess passwords are blocked, and security
  updates install themselves.
- **Automation:** API with keys, webhooks, scheduled commands, and news by email, Slack, Discord, Telegram and Teams.

## Updates

A new version appears as a button in the panel. Press it, and the download is checked and the new version opens by
itself. Your apps keep running, and the version before is kept.

## Learn more

- [Docs](https://opendeploy.fyi/docs) on the website
- [Guide](docs/guide.md): install options, HTTPS, connecting servers, going back, running it from source
- [Status](docs/status.md): every part and how it was tested

## Contribute

Everybody is welcome, from any country and with any level of experience. [CONTRIBUTING.md](CONTRIBUTING.md) shows step by
step how to run OpenDeploy on your computer, which file to change and how to send a pull request.

Found a problem, or missing something? [Open an issue](https://github.com/mh-miyad/OpenDeploy/issues/new/choose). And if
OpenDeploy is useful to you, give it a star.

## License

OpenDeploy is a project of [XiomTech](https://xiomtech.net). It is free and open source under the
[AGPL 3.0](LICENSE), with the terms in [NOTICE](NOTICE):

- Use it for anything, at home and at work, on as many servers as you like. Every feature is included.
- If you change it and let others use it, publish your changes under the same license.
- Keep the credit to XiomTech. Do not present OpenDeploy as your own work, and give your version its own name.

Does your company want to keep its changes private, or put its own name on OpenDeploy? Get a
[paid license](https://opendeploy.fyi/docs/license/).

By sending a change you agree that XiomTech may publish it under the AGPL and offer it in the paid license, see
[CONTRIBUTING.md](CONTRIBUTING.md#license-of-your-work).

OpenDeploy began as a port of [Dokploy](https://github.com/Dokploy/dokploy) to Rust and is not affiliated with it. Those
parts stay under the [Apache License 2.0](LICENSE-APACHE), like OpenDeploy 0.5.5 and older. Code under the `proprietary`
directories of Dokploy is not part of OpenDeploy. The terminal in the browser is
[xterm.js](https://github.com/xtermjs/xterm.js) (MIT license). Dokploy and Coolify are names of their owners.
