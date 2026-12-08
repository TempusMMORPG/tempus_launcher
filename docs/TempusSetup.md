# Tempus Launcher: setup and publishing

The Tempus Launcher is a fork of [Helios Launcher](https://github.com/dscalzi/HeliosLauncher) (MIT) in the
Tempus UI style. It installs the TempusMMO pack, keeps it up to date file by file, and starts the game.

There are two repositories:

| Repository | What it holds |
|---|---|
| `TempusMMORPG/tempus_launcher` | this project: the launcher itself, and the pack tool in `tools/` |
| `TempusMMORPG/tempus-pack` | the pack: `pack.json`, bundled mods, settings files and the manifest the launcher reads |

## 1. Microsoft sign-in (once)

Minecraft sign-in needs an Azure application that belongs to you.

1. Go to https://portal.azure.com, open **Microsoft Entra ID > App registrations > New registration**.
2. Name: `Tempus Launcher`. Supported account types: **Personal Microsoft accounts only**. Register.
3. Open **Authentication > Add a platform > Mobile and desktop applications** and tick
   `https://login.microsoftonline.com/common/oauth2/nativeclient`. Save.
4. The **Application (client) ID** from the Overview page goes in `app/assets/js/ipcconstants.js`
   (`AZURE_CLIENT_ID`); it is already set to the Tempus application. It is not a secret; no client secret is used.
5. New applications must also be approved for the Minecraft services before sign-in works (Mojang's form at
   https://aka.ms/mce-reviewappid). The Tempus application has been approved, so sign-in works; a different
   client ID would need its own approval.

`docs/MicrosoftAuth.md` (from Helios) shows the same steps with pictures.

## 2. The pack (once)

1. Create the GitHub repository `TempusMMORPG/tempus-pack` (public, so the launcher can read it) and clone it
   next to this project.
2. Start it and fill it from your current instance:

   ```
   npm install
   npm run pack -- init
   npm run pack -- import "C:\path\to\your\instance" --files options.txt,config
   ```

   `import` looks every jar in the instance's `mods` folder up on Modrinth by its hash. The ones Modrinth knows
   become Modrinth downloads; the rest are copied into `bundled/mods` and served from the pack repository.
   `--files` copies those settings files and folders into `overrides/` and marks them as kept.
3. Edit `pack.json`: the server address, the pack version, the Fabric loader version.
4. `npm run pack -- publish "First release"` builds `distribution.json` and pushes the pack.

If your pack repository has another name or owner, change `repo` in `pack.json` and `REMOTE_DISTRO_URL` in
`app/assets/js/distromanager.js`.

## 3. Publishing a pack update

```
npm run pack -- update                 newest Modrinth version of every mod (or name the mods)
npm run pack -- add modrinth sodium    add or change one mod; also: curseforge, github, url, bundled
npm run pack -- remove sodium
npm run pack -- publish "What changed"
```

Players get the update the next time they press Play, and only the files that changed are downloaded.

Tempus UI is not on Modrinth and its repository is private, so its jar is bundled in the pack. To ship a new
build, put the jar next to the pack folder and run `npm run pack -- tempusui`, then publish. It takes the newest
`tempusui-*.jar` there and drops the older one from the pack.
Run `npm run pack` with no command for the full list.

### Where a mod comes from

| Source | In `pack.json` |
|---|---|
| Modrinth | `{"source": "modrinth", "project": "sodium", "version": "<version id>"}` |
| CurseForge | `{"source": "curseforge", "projectId": 238222, "fileId": 5101366, "fileName": "x.jar"}` (or set `CURSEFORGE_API_KEY` and leave `fileName` out) |
| GitHub release | `{"source": "github", "repo": "TempusMMORPG/tempusui", "tag": "v0.29.0", "asset": "tempusui-0.29.0.jar"}` |
| Any address | `{"source": "url", "url": "https://.../mod.jar"}` |
| No source | `{"source": "bundled", "file": "bundled/mods/mod.jar"}`: the jar is committed to the pack repository |

Add `"optional": true` to let players switch a mod off in the launcher's settings.

## 4. Player settings survive updates

- Anything the pack does not ship is never touched: JourneyMap data, screenshots, saves, resource packs and
  mods the player added themselves.
- Files in `overrides/` that are marked **kept** (`npm run pack -- keep options.txt`, or a whole folder) are
  installed once and belong to the player from then on. Their controls and settings are not overwritten by
  later pack updates.
- To push a kept file to everyone again, flag it: `npm run pack -- flag options.txt`. Each player's copy is
  replaced once, on their next launch.
- Files in `overrides/` that are not kept always match the pack (use this for configs players must not change).

## 5. Building the launcher

`npm start` runs it from source. `npm run dist` builds the installer for the system you are on into `dist/`.
The GitHub workflow in `.github/workflows/build.yml` builds Windows, macOS and Linux installers on every push
and attaches them to a draft release; publish that release and installed launchers update themselves.

Raise `version` in `package.json` for each launcher release.

## Bringing maps over from Modrinth

Settings > Minecraft > **Import JourneyMap data from Modrinth** asks for the player's Modrinth install of the
pack and copies its JourneyMap maps for the server into Tempus Launcher's game folder
(`app/assets/js/journeymapimport.js`). Nothing is removed from the Modrinth install, and where both have the
same map tile the newer one is kept, so it is safe to run more than once.

## What is different from Helios

- Tempus UI look (`app/assets/css/tempus.css`), Noto Sans, new logo and background.
- The signed-in player's character on the home page (`showCharacter` in `app/assets/js/scripts/landing.js`).
- Kept settings files (`app/assets/js/tempuskeep.js`).
- The home page's server status asks `tempusmmo.kinetic.host:25584` directly (`TEMPUS_STATUS` in `landing.js`).
- The pack tool (`tools/tempus-pack.js`), which replaces Nebula.
