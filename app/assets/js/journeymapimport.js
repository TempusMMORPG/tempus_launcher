/**
 * Brings a player's JourneyMap data for the server over from another launcher's copy of the pack (a Modrinth App
 * profile, or any game folder).
 *
 * JourneyMap keeps one folder per server under journeymap/data/mp, named after the server's entry in the player's
 * server list followed by the server's own world id: "TempusMMO_987dd521~a851~...". The entry's name can differ
 * between two installs, the world id cannot, so folders are matched by that id: map data goes into the folder this
 * install already uses for the same world, or, if the server has not been joined from here yet, into a folder of
 * the same name as the one it came from.
 *
 * Files are copied, never moved or deleted: the other install keeps its maps. Where both sides have the same file,
 * the newer one is kept.
 */
'use strict'

const fs = require('fs')
const path = require('path')

const WORLD_ID = /_([0-9a-f]{8}~[0-9a-f]{4}~[0-9a-f]{4}~[0-9a-f]{4}~[0-9a-f]{12})$/i

async function isDir(p){
    try {
        return (await fs.promises.stat(p)).isDirectory()
    } catch(_err) {
        return false
    }
}

/**
 * Finds the multiplayer map folder for whatever the player picked: a game folder, its journeymap folder, the
 * data or mp folder inside it, or a folder of profiles with exactly one that has maps.
 *
 * @param {string} picked The folder chosen in the dialog.
 * @returns {Promise.<{mp: string|null, several: string[]}>} The mp folder, or the profiles to choose between.
 */
exports.locate = async function(picked){
    for(const tail of [['journeymap', 'data', 'mp'], ['data', 'mp'], ['mp']]){
        const candidate = path.join(picked, ...tail)
        if(await isDir(candidate)) return { mp: candidate, several: [] }
    }
    if(path.basename(picked).toLowerCase() === 'mp' && await isDir(picked)) return { mp: picked, several: [] }
    const found = []
    let names = []
    try {
        names = await fs.promises.readdir(picked)
    } catch(_err) {
        // not readable: nothing found
    }
    for(const name of names){
        if(await isDir(path.join(picked, name, 'journeymap', 'data', 'mp'))) found.push(name)
    }
    if(found.length === 1) return { mp: path.join(picked, found[0], 'journeymap', 'data', 'mp'), several: [] }
    return { mp: null, several: found }
}

async function walk(folder, base, out){
    for(const entry of await fs.promises.readdir(folder, { withFileTypes: true })){
        const full = path.join(folder, entry.name)
        if(entry.isDirectory()) await walk(full, base, out)
        else if(entry.isFile()) out.push(path.relative(base, full))
    }
    return out
}

async function newest(folder){
    try {
        return (await fs.promises.stat(folder)).mtimeMs
    } catch(_err) {
        return 0
    }
}

/**
 * Copies the map folders.
 *
 * @param {string} sourceMp A journeymap/data/mp folder to read.
 * @param {string} gameDir This launcher's game folder for the server.
 * @param {(done: number, total: number) => void} progress Called as files are copied.
 * @returns {Promise.<{worlds: number, copied: number, kept: number, bytes: number, matched: boolean}>}
 */
exports.importMaps = async function(sourceMp, gameDir, progress = () => {}){
    const targetMp = path.join(gameDir, 'journeymap', 'data', 'mp')
    if(path.resolve(sourceMp).toLowerCase() === path.resolve(targetMp).toLowerCase()){
        throw new Error('SAME_FOLDER')
    }
    await fs.promises.mkdir(targetMp, { recursive: true })

    // This install's folders by world id; the one used most recently wins.
    const mine = new Map()
    for(const entry of await fs.promises.readdir(targetMp, { withFileTypes: true })){
        const id = entry.isDirectory() ? WORLD_ID.exec(entry.name) : null
        if(id == null) continue
        const stamp = await newest(path.join(targetMp, entry.name))
        const known = mine.get(id[1].toLowerCase())
        if(known == null || stamp > known.stamp) mine.set(id[1].toLowerCase(), { name: entry.name, stamp })
    }

    // Oldest first, so that where two source folders hold the same world the newer one's files are the ones kept.
    const sources = []
    for(const entry of await fs.promises.readdir(sourceMp, { withFileTypes: true })){
        if(!entry.isDirectory()) continue
        const folder = path.join(sourceMp, entry.name)
        const files = await walk(folder, folder, [])
        if(files.length > 0) sources.push({ name: entry.name, folder, files, stamp: await newest(folder) })
    }
    sources.sort((a, b) => a.stamp - b.stamp)

    const total = sources.reduce((sum, s) => sum + s.files.length, 0)
    const result = { worlds: sources.length, copied: 0, kept: 0, bytes: 0, matched: false }
    let done = 0
    for(const source of sources){
        const id = WORLD_ID.exec(source.name)
        const match = id != null ? mine.get(id[1].toLowerCase()) : null
        if(match != null) result.matched = true
        const target = path.join(targetMp, match != null ? match.name : source.name)
        for(const relative of source.files){
            const from = path.join(source.folder, relative), to = path.join(target, relative)
            const have = await fs.promises.stat(to).catch(() => null)
            const stat = await fs.promises.stat(from)
            // (to the second: some drives do not keep a file's date any finer than that)
            if(have != null && have.mtimeMs >= stat.mtimeMs - 1000){
                result.kept++
            } else {
                await fs.promises.mkdir(path.dirname(to), { recursive: true })
                await fs.promises.copyFile(from, to)
                // The copy carries the original's date, so a second import does not copy it again.
                await fs.promises.utimes(to, stat.atime, stat.mtime).catch(() => {})
                result.copied++
                result.bytes += stat.size
            }
            if(++done % 25 === 0 || done === total) progress(done, total)
        }
    }
    return result
}

/** Where the Modrinth App keeps its profiles on this system, if it is installed. */
exports.modrinthProfiles = function(){
    const root = process.env.APPDATA
        || (process.platform === 'darwin' ? path.join(process.env.HOME || '', 'Library', 'Application Support') : path.join(process.env.HOME || '', '.local', 'share'))
    for(const name of ['ModrinthApp', 'com.modrinth.theseus']){
        const folder = path.join(root, name, 'profiles')
        if(fs.existsSync(folder)) return folder
    }
    return null
}
