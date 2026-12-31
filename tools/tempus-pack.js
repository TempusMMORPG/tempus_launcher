#!/usr/bin/env node
/**
 * tempus-pack: builds and publishes the Tempus modpack for the Tempus Launcher.
 *
 * The pack lives in its own git repository (the "pack folder"):
 *
 *   pack.json           what the pack is: the server, the Fabric version, every mod and where it comes from
 *   bundled/            mods and other files that have no download anywhere else; served straight from the repo
 *   overrides/          files copied into the game folder (configs, options.txt, resource packs ...)
 *                       ("links" in pack.json lists game-folder files that are downloaded from elsewhere instead)
 *   fabric/             the Fabric profile the tool writes
 *   distribution.json   the manifest the launcher reads; written by "build", never edited by hand
 *
 * Players only ever download the files that changed: the launcher checks each file's size and MD5 against the
 * manifest and fetches the ones that differ.
 *
 * Commands (run from the launcher project: npm run pack -- <command> [--dir <pack folder>]):
 *
 *   init                                   start a pack folder with an example pack.json
 *   import <game folder>                   build pack.json from an existing instance: every jar in its mods
 *        [--files options.txt,config]      folder is looked up on Modrinth by its hash; the ones Modrinth does
 *                                          not know are copied to bundled/. --files also copies those settings
 *                                          files or folders into overrides/ as "kept" files.
 *   add modrinth <slug> [version]          add or replace a mod (latest for the pack's Minecraft version if no
 *   add curseforge <projectId> <fileId>    version is given)
 *   add github <owner/repo> <tag> <asset>
 *   add url <https://...jar>
 *   add bundled <path to jar>              copies the jar into bundled/mods (an older build of the same mod goes)
 *   tempusui [folder]                      bundle the newest tempusui-*.jar found in a folder (default: the folder
 *                                          the pack folder is in)
 *   remove <name>                          take a mod out (matches slug, file name or part of either)
 *   update [slug ...]                      move Modrinth mods to their newest version for this Minecraft version
 *   keep <path> / unkeep <path>            mark an overrides file as the player's own after first install
 *   flag <path>                            push a kept file to everyone once more (raises its revision)
 *   build                                  resolve everything and write distribution.json
 *   publish [message]                      build, then git add, commit and push the pack folder
 *
 * CurseForge files need an API key in the CURSEFORGE_API_KEY environment variable, or a "fileName" in the
 * entry so the download address can be worked out without one.
 */
'use strict'

const fs = require('fs')
const path = require('path')
const crypto = require('crypto')
const { execFileSync } = require('child_process')

const args = process.argv.slice(2)
function option(name, fallback){
    const i = args.indexOf('--' + name)
    if(i < 0) return fallback
    const value = args[i + 1]
    args.splice(i, 2)
    return value
}
const DIR = path.resolve(option('dir', process.env.TEMPUS_PACK_DIR || path.join(__dirname, '..', '..', 'tempus-pack')))
const FILES_OPTION = option('files', '')
const PACK = path.join(DIR, 'pack.json')
const CACHE = path.join(DIR, '.cache')
const UA = 'TempusMMORPG/tempus_launcher tempus-pack'

// ---------------------------------------------------------------- small helpers

function fail(message){
    console.error('\n' + message + '\n')
    process.exit(1)
}

function readPack(){
    if(!fs.existsSync(PACK)) fail(`No pack.json in ${DIR}. Run "init" first, or point --dir at the pack folder.`)
    return JSON.parse(fs.readFileSync(PACK, 'utf8'))
}

function writePack(pack){
    fs.writeFileSync(PACK, JSON.stringify(pack, null, 2) + '\n')
}

function hashFile(file, algorithm){
    return crypto.createHash(algorithm).update(fs.readFileSync(file)).digest('hex')
}

function clean(text){
    return String(text).toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '') || 'x'
}

async function getJson(url, init){
    const res = await fetch(url, { ...init, headers: { 'User-Agent': UA, ...(init && init.headers) } })
    if(!res.ok) throw new Error(`${res.status} ${res.statusText} from ${url}`)
    return res.json()
}

/** Downloads a file once (kept in .cache by its address) and returns where it is. */
async function download(url){
    fs.mkdirSync(CACHE, { recursive: true })
    const file = path.join(CACHE, crypto.createHash('sha1').update(url).digest('hex'))
    if(fs.existsSync(file) && fs.statSync(file).size > 0) return file
    process.stdout.write(`  downloading ${decodeURIComponent(url.split('/').pop())} ... `)
    const res = await fetch(url, { headers: { 'User-Agent': UA }, redirect: 'follow' })
    if(!res.ok) throw new Error(`${res.status} ${res.statusText} from ${url}`)
    fs.writeFileSync(file + '.part', Buffer.from(await res.arrayBuffer()))
    fs.renameSync(file + '.part', file)
    console.log('done')
    return file
}

/** What the launcher needs to know about one file: where to get it, how big it is, its MD5. */
async function artifact(url, localFile){
    const file = localFile || await download(url)
    return { size: fs.statSync(file).size, MD5: hashFile(file, 'md5'), url }
}

function repoUrl(pack, relative){
    const r = pack.repo
    return `https://raw.githubusercontent.com/${r.owner}/${r.name}/${r.branch || 'main'}/` + relative.split(/[\\/]/).map(encodeURIComponent).join('/')
}

function walkFiles(folder, base = folder){
    if(!fs.existsSync(folder)) return []
    const out = []
    for(const entry of fs.readdirSync(folder, { withFileTypes: true })){
        const full = path.join(folder, entry.name)
        if(entry.isDirectory()) out.push(...walkFiles(full, base))
        else out.push(path.relative(base, full).split(path.sep).join('/'))
    }
    return out
}

// ---------------------------------------------------------------- where mods come from

const MODRINTH = 'https://api.modrinth.com/v2'

async function modrinthVersion(pack, slug, version){
    if(version){
        // A version id, or a version number of that project.
        try {
            return await getJson(`${MODRINTH}/version/${encodeURIComponent(version)}`)
        } catch(_err) {
            return await getJson(`${MODRINTH}/project/${encodeURIComponent(slug)}/version/${encodeURIComponent(version)}`)
        }
    }
    const query = `loaders=${encodeURIComponent('["fabric"]')}&game_versions=${encodeURIComponent(JSON.stringify([pack.server.minecraftVersion]))}`
    const versions = await getJson(`${MODRINTH}/project/${encodeURIComponent(slug)}/version?${query}`)
    if(versions.length === 0) throw new Error(`Modrinth has no Fabric ${pack.server.minecraftVersion} version of ${slug}`)
    return versions[0]
}

function modrinthEntry(slug, version){
    const file = version.files.find(f => f.primary) || version.files[0]
    return { source: 'modrinth', project: slug, version: version.id, versionNumber: version.version_number, file: file.filename, url: file.url }
}

/** Turns one pack.json mod entry into {name, version, url, localFile?}. */
async function resolveMod(pack, mod){
    switch(mod.source){
        case 'modrinth': {
            if(mod.url) return { name: mod.project, version: mod.versionNumber || mod.version, url: mod.url }
            const entry = modrinthEntry(mod.project, await modrinthVersion(pack, mod.project, mod.version))
            Object.assign(mod, entry)
            return { name: mod.project, version: entry.versionNumber, url: entry.url }
        }
        case 'curseforge': {
            let fileName = mod.fileName
            let url = mod.url
            if(!url && process.env.CURSEFORGE_API_KEY){
                const data = (await getJson(`https://api.curseforge.com/v1/mods/${mod.projectId}/files/${mod.fileId}`,
                    { headers: { 'x-api-key': process.env.CURSEFORGE_API_KEY } })).data
                fileName = data.fileName
                url = data.downloadUrl
            }
            if(!fileName) throw new Error(`CurseForge file ${mod.projectId}/${mod.fileId}: set CURSEFORGE_API_KEY, or give the entry a "fileName"`)
            // Mods that switch off third-party downloads have no address in the API; the CDN address still works.
            if(!url) url = `https://edge.forgecdn.net/files/${Math.floor(mod.fileId / 1000)}/${mod.fileId % 1000}/${encodeURIComponent(fileName)}`
            mod.fileName = fileName
            mod.url = url
            return { name: `cf-${mod.projectId}`, version: String(mod.fileId), url }
        }
        case 'github': {
            const url = `https://github.com/${mod.repo}/releases/download/${encodeURIComponent(mod.tag)}/${encodeURIComponent(mod.asset)}`
            return { name: mod.repo.split('/').pop(), version: mod.tag, url }
        }
        case 'url':
            return { name: path.basename(new URL(mod.url).pathname, '.jar'), version: mod.version || crypto.createHash('sha1').update(mod.url).digest('hex').slice(0, 10), url: mod.url }
        case 'bundled': {
            const local = path.join(DIR, mod.file)
            if(!fs.existsSync(local)) throw new Error(`Bundled file missing: ${mod.file}`)
            // The version is the file's own hash, so replacing the jar under the same name is still an update.
            return { name: path.basename(mod.file, '.jar'), version: hashFile(local, 'sha1').slice(0, 10), url: repoUrl(pack, mod.file), localFile: local }
        }
        default:
            throw new Error(`Unknown mod source "${mod.source}"`)
    }
}

// ---------------------------------------------------------------- Fabric

function mavenPath(name){
    const [group, artifactId, version] = name.split(':')
    return `${group.replace(/\./g, '/')}/${artifactId}/${version}/${artifactId}-${version}.jar`
}

/** The Fabric profile (what to add to vanilla to start Fabric): from Fabric's own service, or built from the loader jar. */
async function fabricProfile(mc, loader){
    try {
        return await getJson(`https://meta.fabricmc.net/v2/versions/loader/${mc}/${loader}/profile/json`)
    } catch(_err) {
        console.log('  Fabric meta service not reachable, building the profile from the loader jar instead')
    }
    const AdmZip = require('adm-zip')
    const loaderName = `net.fabricmc:fabric-loader:${loader}`
    const jar = await download('https://maven.fabricmc.net/' + mavenPath(loaderName))
    const installer = JSON.parse(new AdmZip(jar).readAsText('fabric-installer.json'))
    const libraries = [...installer.libraries.common, ...(installer.libraries.client || [])]
        .map(l => ({ name: l.name, url: l.url || 'https://maven.fabricmc.net/' }))
    libraries.push({ name: `net.fabricmc:intermediary:${mc}`, url: 'https://maven.fabricmc.net/' })
    libraries.push({ name: loaderName, url: 'https://maven.fabricmc.net/' })
    return {
        id: `fabric-loader-${loader}-${mc}`,
        inheritsFrom: mc,
        releaseTime: new Date(0).toISOString(),
        time: new Date(0).toISOString(),
        type: 'release',
        mainClass: typeof installer.mainClass === 'string' ? installer.mainClass : installer.mainClass.client,
        arguments: { game: [], jvm: ['-DFabricMcEmu= net.minecraft.client.main.Main '] },
        libraries
    }
}

async function fabricModule(pack){
    const mc = pack.server.minecraftVersion
    const loader = pack.loader.version
    const profile = await fabricProfile(mc, loader)
    const relative = `fabric/${profile.id}.json`
    fs.mkdirSync(path.join(DIR, 'fabric'), { recursive: true })
    fs.writeFileSync(path.join(DIR, relative), JSON.stringify(profile, null, 2) + '\n')
    const loaderName = `net.fabricmc:fabric-loader:${loader}`
    const subModules = [{
        id: profile.id,
        name: 'Fabric (version.json)',
        type: 'VersionManifest',
        artifact: await artifact(repoUrl(pack, relative), path.join(DIR, relative))
    }]
    for(const lib of profile.libraries){
        if(lib.name === loaderName) continue
        subModules.push({
            id: lib.name,
            name: `Fabric (${lib.name.split(':')[1]})`,
            type: 'Library',
            artifact: await artifact((lib.url || 'https://maven.fabricmc.net/').replace(/\/?$/, '/') + mavenPath(lib.name))
        })
    }
    return {
        id: loaderName,
        name: 'Fabric (fabric-loader)',
        type: 'Fabric',
        artifact: await artifact('https://maven.fabricmc.net/' + mavenPath(loaderName)),
        subModules
    }
}

// ---------------------------------------------------------------- build

async function build(){
    const pack = readPack()
    if(!pack.repo || !pack.repo.owner || !pack.repo.name) fail('pack.json needs "repo": {"owner", "name", "branch"}: the GitHub repository this folder is pushed to.')
    console.log(`Building ${pack.server.name} ${pack.server.version} (Minecraft ${pack.server.minecraftVersion}, Fabric ${pack.loader.version})`)
    const modules = [await fabricModule(pack)]

    const seen = new Set()
    for(const mod of pack.mods || []){
        const r = await resolveMod(pack, mod)
        const id = `tempus.${clean(mod.source)}:${clean(r.name)}:${clean(r.version)}@jar`
        if(seen.has(id)) throw new Error(`Two mods resolve to the same thing: ${id}`)
        seen.add(id)
        const known = mod.md5 && mod.size ? { size: mod.size, MD5: mod.md5, url: r.url } : null
        const module = { id, name: mod.name || r.name, type: 'FabricMod', artifact: known || await artifact(r.url, r.localFile) }
        if(mod.optional) module.required = { value: false, def: mod.enabledByDefault !== false }
        modules.push(module)
    }

    // links: files for the game folder that are downloaded from somewhere else (a resource pack or shader pack
    // on Modrinth, say) instead of being kept in this repository: {path, url, size, md5, enable}.
    for(const link of pack.links || []){
        const known = link.md5 && link.size ? { size: link.size, MD5: link.md5, url: link.url } : await artifact(link.url)
        const module = { id: link.path, name: link.path, type: 'File', artifact: { ...known, path: link.path } }
        // "enable": a resource pack the launcher switches on once for players who already have their own options.txt.
        if(link.enable) module.tempus = { enablePack: true }
        modules.push(module)
    }

    // overrides/: every file there goes into the game folder. Settings marked "keep" are the player's after the first install.
    const settings = pack.files || {}
    const overrides = path.join(DIR, 'overrides')
    let kept = 0
    for(const relative of walkFiles(overrides)){
        // A rule for a folder covers everything inside it; the longest matching rule wins.
        const rule = Object.keys(settings).filter(k => relative === k || relative.startsWith(k.replace(/\/?$/, '/')))
            .sort((a, b) => b.length - a.length)[0]
        const conf = rule ? settings[rule] : {}
        const module = {
            id: relative,
            name: relative,
            type: 'File',
            artifact: { ...(await artifact(repoUrl(pack, 'overrides/' + relative), path.join(overrides, relative))), path: relative }
        }
        if(conf.keep){
            module.tempus = { keep: true, revision: conf.revision || 1 }
            kept++
        }
        modules.push(module)
    }

    const s = pack.server
    const distribution = {
        version: '1.0.0',
        rss: pack.rss || '',
        ...(pack.discord ? { discord: pack.discord } : {}),
        servers: [{
            id: s.id,
            name: s.name,
            description: s.description || '',
            icon: s.icon || '',
            version: s.version,
            address: s.address,
            minecraftVersion: s.minecraftVersion,
            ...(s.discord ? { discord: s.discord } : {}),
            mainServer: true,
            autoconnect: s.autoconnect !== false,
            javaOptions: s.javaOptions || { supported: '>=21', suggestedMajor: 21 },
            modules
        }]
    }
    fs.writeFileSync(path.join(DIR, 'distribution.json'), JSON.stringify(distribution, null, 2) + '\n')
    writePack(pack) // resolved Modrinth and CurseForge addresses are remembered, so later builds need no lookups
    const total = modules.reduce((sum, m) => sum + m.artifact.size + (m.subModules || []).reduce((x, y) => x + y.artifact.size, 0), 0)
    console.log(`\nWrote distribution.json: ${(pack.mods || []).length} mods, ${walkFiles(overrides).length} files (${kept} kept as the player's own), ${(total / 1048576).toFixed(1)} MB in all.`)
    return pack
}

// ---------------------------------------------------------------- commands

async function importInstance(folder){
    if(!folder || !fs.existsSync(path.join(folder, 'mods'))) fail('Give the game folder to import: the one that has a "mods" folder in it.')
    const pack = readPack()
    const jars = fs.readdirSync(path.join(folder, 'mods')).filter(f => f.toLowerCase().endsWith('.jar'))
    const hashes = {}
    for(const jar of jars) hashes[hashFile(path.join(folder, 'mods', jar), 'sha1')] = jar
    console.log(`Looking up ${jars.length} mods on Modrinth ...`)
    let known = {}
    try {
        known = await getJson(`${MODRINTH}/version_files`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ hashes: Object.keys(hashes), algorithm: 'sha1' })
        })
    } catch(err) {
        fail('Could not reach Modrinth: ' + err.message)
    }
    const projectIds = [...new Set(Object.values(known).map(v => v.project_id))]
    const slugs = {}
    for(let i = 0; i < projectIds.length; i += 100){
        const batch = await getJson(`${MODRINTH}/projects?ids=${encodeURIComponent(JSON.stringify(projectIds.slice(i, i + 100)))}`)
        for(const p of batch) slugs[p.id] = p.slug
    }
    const mods = []
    let bundled = 0
    for(const [sha1, jar] of Object.entries(hashes).sort((a, b) => a[1].localeCompare(b[1]))){
        const version = known[sha1]
        if(version){
            const file = version.files.find(f => f.hashes.sha1 === sha1) || version.files[0]
            // The jar on disk is the very file Modrinth serves (same hash), so its size and MD5 are taken from
            // it here and "build" does not have to download the whole pack again.
            const local = path.join(folder, 'mods', jar)
            mods.push({ source: 'modrinth', project: slugs[version.project_id] || version.project_id, version: version.id,
                versionNumber: version.version_number, file: file.filename, url: file.url,
                size: fs.statSync(local).size, md5: hashFile(local, 'md5') })
        } else {
            const target = path.join('bundled', 'mods', jar)
            fs.mkdirSync(path.join(DIR, 'bundled', 'mods'), { recursive: true })
            fs.copyFileSync(path.join(folder, 'mods', jar), path.join(DIR, target))
            mods.push({ source: 'bundled', file: target.split(path.sep).join('/') })
            bundled++
        }
    }
    pack.mods = mods
    pack.files = pack.files || {}
    for(const item of FILES_OPTION.split(',').map(s => s.trim()).filter(Boolean)){
        const from = path.join(folder, item)
        if(!fs.existsSync(from)){
            console.log(`  (no ${item} in that folder, skipped)`)
            continue
        }
        fs.cpSync(from, path.join(DIR, 'overrides', item), { recursive: true })
        pack.files[item.split(path.sep).join('/')] = { keep: true, revision: 1 }
    }
    writePack(pack)
    console.log(`\npack.json now lists ${mods.length} mods: ${mods.length - bundled} from Modrinth, ${bundled} bundled (copied to bundled/mods because Modrinth does not have them).`)
    if(bundled > 0) console.log('Check the bundled ones: any that are on CurseForge or GitHub can be switched to that source with "add".')
}

function sameMod(mod, name){
    const n = name.toLowerCase()
    return [mod.project, mod.file, mod.asset, mod.repo, mod.url, mod.fileName, String(mod.projectId || '')]
        .some(v => v && String(v).toLowerCase().includes(n))
}

async function add(source, a, b, c){
    const pack = readPack()
    pack.mods = pack.mods || []
    let entry
    if(source === 'modrinth'){
        if(!a) fail('add modrinth <slug> [version]')
        entry = modrinthEntry(a, await modrinthVersion(pack, a, b))
        pack.mods = pack.mods.filter(m => !(m.source === 'modrinth' && m.project === a))
    } else if(source === 'curseforge'){
        if(!a || !b) fail('add curseforge <projectId> <fileId> [fileName]')
        entry = { source, projectId: Number(a), fileId: Number(b), ...(c ? { fileName: c } : {}) }
        pack.mods = pack.mods.filter(m => !(m.source === 'curseforge' && m.projectId === Number(a)))
    } else if(source === 'github'){
        if(!a || !b || !c) fail('add github <owner/repo> <tag> <asset file name>')
        entry = { source, repo: a, tag: b, asset: c }
        pack.mods = pack.mods.filter(m => !(m.source === 'github' && m.repo === a))
    } else if(source === 'url'){
        if(!a) fail('add url <https://...jar>')
        entry = { source, url: a }
    } else if(source === 'bundled'){
        if(!a || !fs.existsSync(a)) fail('add bundled <path to a jar>')
        const target = 'bundled/mods/' + path.basename(a)
        fs.mkdirSync(path.join(DIR, 'bundled', 'mods'), { recursive: true })
        fs.copyFileSync(a, path.join(DIR, target))
        entry = { source, file: target }
        // A newer build of a mod takes the place of the older one: same name up to the version number.
        const base = file => path.basename(file).replace(/-\d.*$/, '').toLowerCase()
        for(const old of pack.mods.filter(m => m.source === 'bundled' && m.file !== target && base(m.file) === base(target))){
            try {
                fs.unlinkSync(path.join(DIR, old.file))
            } catch(_err) {
                console.log(`  ${old.file} is no longer in the pack but could not be deleted; remove it by hand.`)
            }
            console.log(`  replaces ${old.file}`)
        }
        pack.mods = pack.mods.filter(m => !(m.source === 'bundled' && (m.file === target || base(m.file) === base(target))))
    } else {
        fail('add modrinth | curseforge | github | url | bundled ...')
    }
    pack.mods.push(entry)
    writePack(pack)
    console.log('Added ' + JSON.stringify(entry))
}

async function update(names){
    const pack = readPack()
    let changed = 0
    for(const mod of pack.mods || []){
        if(mod.source !== 'modrinth') continue
        if(names.length > 0 && !names.some(n => sameMod(mod, n))) continue
        const latest = modrinthEntry(mod.project, await modrinthVersion(pack, mod.project))
        if(latest.version !== mod.version){
            console.log(`  ${mod.project}: ${mod.versionNumber || mod.version} -> ${latest.versionNumber}`)
            Object.assign(mod, latest)
            delete mod.size
            delete mod.md5
            changed++
        }
    }
    writePack(pack)
    console.log(changed === 0 ? 'Everything is already on its newest version.' : `${changed} mods updated in pack.json. Run "build" or "publish".`)
}

function setFile(relative, change){
    const pack = readPack()
    const key = relative.split(path.sep).join('/').replace(/^overrides\//, '').replace(/\/$/, '')
    if(!fs.existsSync(path.join(DIR, 'overrides', key))) fail(`There is no overrides/${key} in the pack folder.`)
    pack.files = pack.files || {}
    pack.files[key] = change(pack.files[key] || {})
    writePack(pack)
    console.log(`${key}: ${JSON.stringify(pack.files[key])}`)
}

function init(){
    fs.mkdirSync(DIR, { recursive: true })
    if(fs.existsSync(PACK)) fail('There is already a pack.json in ' + DIR)
    writePack({
        repo: { owner: 'TempusMMORPG', name: 'tempus-pack', branch: 'main' },
        server: {
            id: 'Tempus-1.21.1',
            name: 'TempusMMO',
            description: 'Cobblemon MMO in the Tempus Region',
            icon: '',
            version: '1.0.0',
            address: 'play.example.com:25565',
            minecraftVersion: '1.21.1',
            autoconnect: true,
            javaOptions: { supported: '>=21', suggestedMajor: 21, ram: { recommended: 6144, minimum: 4096 } }
        },
        loader: { type: 'fabric', version: '0.17.2' },
        rss: '',
        mods: [],
        files: {}
    })
    for(const d of ['bundled/mods', 'overrides']) fs.mkdirSync(path.join(DIR, d), { recursive: true })
    fs.writeFileSync(path.join(DIR, '.gitignore'), '.cache/\n')
    console.log(`Started a pack in ${DIR}. Edit pack.json (server address, versions), then "import" or "add" mods.`)
}

function publish(message){
    const git = (...a) => execFileSync('git', a, { cwd: DIR, stdio: 'inherit' })
    if(!fs.existsSync(path.join(DIR, '.git'))) fail(`${DIR} is not a git repository yet. Create the GitHub repository, then: git init, git remote add origin <url>.`)
    git('add', '-A')
    try {
        git('commit', '-m', message || `Pack update ${new Date().toISOString().slice(0, 16).replace('T', ' ')}`)
    } catch(_err) {
        console.log('Nothing new to commit.')
    }
    git('push')
    console.log('\nPublished. Players get the update the next time they press Play.')
}

async function main(){
    const [command, ...rest] = args
    switch(command){
        case 'init': return init()
        case 'import': return importInstance(rest[0])
        case 'add': return add(...rest)
        case 'remove': {
            if(!rest[0]) fail('remove <name>')
            const pack = readPack()
            const before = (pack.mods || []).length
            pack.mods = (pack.mods || []).filter(m => !sameMod(m, rest[0]))
            writePack(pack)
            return console.log(`Removed ${before - pack.mods.length} mod(s).`)
        }
        case 'update': return update(rest)
        case 'tempusui': {
            // The newest tempusui-*.jar in a folder (by default the one the pack folder sits in) becomes the pack's Tempus UI.
            const folder = path.resolve(rest[0] || path.join(DIR, '..'))
            const jars = fs.readdirSync(folder).filter(f => /^tempusui-\d.*\.jar$/i.test(f))
                .map(f => ({ f, t: fs.statSync(path.join(folder, f)).mtimeMs })).sort((x, y) => y.t - x.t)
            if(!jars.length) fail(`No tempusui-*.jar in ${folder}`)
            return add('bundled', path.join(folder, jars[0].f))
        }
        case 'keep': return setFile(rest[0] || fail('keep <path>'), c => ({ ...c, keep: true, revision: c.revision || 1 }))
        case 'unkeep': return setFile(rest[0] || fail('unkeep <path>'), c => ({ ...c, keep: false }))
        case 'flag': return setFile(rest[0] || fail('flag <path>'), c => ({ ...c, keep: true, revision: (c.revision || 1) + 1 }))
        case 'build': return build()
        case 'publish': await build(); return publish(rest.join(' '))
        default:
            console.log(fs.readFileSync(__filename, 'utf8').split('*/')[0].replace(/^#!.*\n\/\*\*\n?/, '').replace(/^ \* ?/gm, ''))
    }
}

main().catch(err => fail('Failed: ' + err.message))
