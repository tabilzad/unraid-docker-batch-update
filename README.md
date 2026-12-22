# Docker Batch Update for Unraid

Pick which Docker containers to update and update them all in one go, instead of clicking **apply update** on each one.

Unraid's Docker page has **Update All**, or you can update containers one at a time. This plugin adds a **Batch Update** tab to the Docker page for the in-between case. Tick the containers you want and click **Update Selected**. They are updated **one after another, in order**, with the normal Unraid progress window.

## Features

- Lists every container in the same order as the Docker Containers page, under a status strip: updates available, how many you picked, when the last update check ran, and whether an update is already running
- Views for **updates available**, **all** and **running** containers, plus a filter by name or image
- Checkboxes with select all, and shift-click to pick a range
- Shows the current and new image digests
- **Check for Updates** button, which runs the stock Unraid update check and says what it found, including when it could not reach the internet. The check runs on the server: it carries on if you reload or leave the page, and every open Batch Update tab shows it until it ends, the scheduled check included. While it runs, a banner says how long it has taken so far and what to expect
- The **All** view lets you force-update containers that are already up to date. Picks stay picked when you switch views or filter
- The confirmation step lists the run order; drag a row or use the arrows to change it for that run. It marks forced updates and says how many running containers will be restarted
- While the run executes, each row shows queued, updating, updated or not updated, and a summary reports the outcome at the end, including any container that did not start again or no longer exists
- Greys out containers Unraid can't update itself (Docker Compose, containers without an Unraid template), and says why
- Won't start if another container update or an update check is already running, and shows when one was started from the Containers tab

## How it works

The plugin doesn't have its own update logic. It passes your selection to Unraid's own `update_container` script, the same one behind **apply update** and **Update All**. For each container in turn, that script:

1. pulls the new image
2. stops the container if it is running
3. recreates it from its Unraid template
4. starts it again only if it was running before
5. removes the old image once nothing uses it

So containers update exactly as they would from the Docker page, with Tailscale integration, WireGuard routes and so on all handled.

## Installation

In the Unraid web UI, go to **Plugins → Install Plugin** and paste:

```
https://raw.githubusercontent.com/tabilzad/unraid-docker-batch-update/main/plugin/docker.batch.update.plg
```

Then open **Docker → Batch Update**.

Requires Unraid 7.0 or newer. Tested on 7.3.2.

![The Batch Update tab with three containers selected](https://raw.githubusercontent.com/tabilzad/unraid-docker-batch-update/main/docs/screenshots/overview.png)

![A run in progress: one container updated, one updating, one queued](https://raw.githubusercontent.com/tabilzad/unraid-docker-batch-update/main/docs/screenshots/run-progress.png)

## Tips

- Updates run in the order shown, which is the Docker Containers page order. To update a database before the apps that use it, move it up in the confirmation step for that run, or drag it higher on the Docker Containers page to change the order for good.
- You can close the progress window, reload the page or leave it. The update keeps going in the background, just like **Update All**. Come back to the Batch Update tab in the same browser within six hours and it picks the run up again: each container's progress while it runs, the outcome once it has ended.

## Development

```
plugin/docker.batch.update.plg        plugin installer (pluginURL points here)
src/usr/local/emhttp/plugins/docker.batch.update/
  DockerBatchUpdate.page              the "Batch Update" tab (Menu="Docker:2")
  include/ContainerList.php           JSON list of containers + update state
  include/CheckUpdates.php            runs the stock update check in the background; says whether one runs and how the last went
  include/LastCheck.php               when the update check last ran (an update run is not a check)
  include/LastCheckNote.php           records, after an update run, that it was not a check
  javascript/batch.js                 UI logic
  sheets/batch.css                    styles
  images/docker.batch.update.png      plugin icon
  README.md                           text shown on the Plugins page
archive/                              built packages, downloaded by the .plg
docs/screenshots/                     screenshots used by this README and pull requests
plugins/docker.batch.update.xml       Community Applications plugin wrapper
ca_profile.xml                        Community Applications maintainer profile
build.sh                              builds archive/<name>-<version>-noarch-1.txz and stamps version + MD5 into the .plg
dev-deploy.sh                         copies src/ into the running web UI for quick testing (RAM only)
tests/                                page behaviour tests: the page and batch.js in jsdom against a fake Unraid server
tests/php/                            the update check endpoint under PHP-FPM, with stand-ins for the stock code
```

Tests: `cd tests && npm ci && npm test` (Node 20 or later). They load the real `.page` markup and `batch.js` into jsdom with fake timers. A scripted server stands in for the stock endpoints, the Containers tab and `update_container`, modelled on webGUI 7.3, plus the 7.4 task queue. CI runs them on every push.

`tests/php/check-endpoint.sh` runs `include/CheckUpdates.php` under PHP-FPM in Docker, talking FastCGI to it as nginx does: the check answers at once and runs on, only one runs at a time, and one that dies is reported as failed. The command is at the top of the script. CI runs it too.

Quick test on an Unraid box: `./dev-deploy.sh`, then reload the Docker page. Undo with `./dev-deploy.sh --remove`. This is only for a copy deployed by the script: if the plugin was installed from the Plugins page, remove it there (or with `plugin remove docker.batch.update.plg`). The script refuses to run while a real install is present.

### Releasing

Unraid servers install and update from `plugin/docker.batch.update.plg` on the `main` branch. **Any change to the `.plg` pushed to `main` is a release.**

How an update reaches users: Unraid downloads the `.plg` from its `pluginURL`. If the `version` there is newer than the installed one, Unraid offers the update. Installing it downloads the `.txz` from `archive/` named in the `.plg`, checks its MD5 and swaps the package. Community Applications reads the same `.plg`, so there is nothing to resubmit.

Steps:

1. Make changes under `src/` and test them with `./dev-deploy.sh` (or install a branch's raw `.plg` URL on a test server)
2. Add an entry to `<CHANGES>` in `plugin/docker.batch.update.plg`:
   ```
   ###2026.10.20
   - What changed, in user terms
   ```
3. Run `./build.sh`. It builds `archive/docker.batch.update-<version>-noarch-1.txz` and writes the version and MD5 into the `.plg`. The version defaults to today's date.
4. Commit the `.plg` **and** the new `.txz` in the same commit, then push to `main`

Rules:

- **Versions are compared as plain text** (`strcmp`), not numerically. Always use zero-padded `YYYY.MM.DD`. For a second release on the same day add a suffix, for example `./build.sh 2026.10.20a` or `2026.10.20.1`, both of which sort after `2026.10.20`. Never use schemes like `1.9` → `1.10`.
- **Never push a `.plg` without its `.txz`.** Every user who updates would get a failed download. CI catches this, but only after the push.
- **Develop on a branch and merge to `main` only to release.** Whatever is on `main` goes live.
- **Keep old packages in `archive/`.** To roll back, release the previous code under a new, higher version. A lower version is never offered as an update.
- **Raise `min=` in the `.plg`** when relying on features of a newer Unraid release, so older servers refuse the update instead of breaking.
- **Never move or rename `plugin/docker.batch.update.plg`.** Every installed copy and the Community Applications listing point at that exact URL.
- Only when changing the Community Applications listing text (`plugins/docker.batch.update.xml` or `ca_profile.xml`): push, then run **Validate** and **Scan** again at https://ca.unraid.net/submit. Routine releases don't touch these files.
- Once a release is on `main` and CI passes, CI tags it and publishes it on the [Releases](https://github.com/tabilzad/unraid-docker-batch-update/releases) page, with its `<CHANGES>` entry as the notes and the package attached. Nothing to do by hand. For a release CI missed, `.github/publish-release.sh <commit>` does the same.

CI (`.github/workflows/validate.yml`) checks that the PHP/JS/XML are valid, that `build.sh` builds `src/` into a package, and that the package the `.plg` points at exists, has a matching MD5, LF line endings and a `<CHANGES>` entry. When the `.plg` changes (a release), that package must contain exactly what is in `src/`; between releases CI only notes that `src/` is ahead of it. After a push to `main` passes, CI publishes a new `.plg` version as a GitHub release.

## License

[MIT](LICENSE)
