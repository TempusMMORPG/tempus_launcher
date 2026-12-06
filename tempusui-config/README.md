# Tempus UI client config

The files under `config/tempusui/` here (the music and `music.json`) are downloaded by Tempus Launcher into each
player's game folder. They are not part of the installer.

To change them: edit or add files here, then in the pack folder update the matching `links` entries in `pack.json`
(path, url, size, md5), run `npm run pack -- build`, and publish the pack. Players get only the files that changed.
The url of a file is
`https://raw.githubusercontent.com/TempusMMORPG/tempus_launcher/main/tempusui-config/<path>`.
