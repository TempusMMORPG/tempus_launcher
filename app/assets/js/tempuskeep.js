/**
 * Tempus: files the pack ships that belong to the player afterwards.
 *
 * A pack can ship starting copies of settings files (controls in options.txt, mod configs, key bindings and so
 * on). Those are marked in the manifest as kept:
 *
 *     { "type": "File", ..., "tempus": { "keep": true, "revision": 2 } }
 *
 * A kept file is downloaded when the player does not have it yet. After that it is theirs: the launcher never
 * checks it against the pack again, so whatever the player (or the game) changes in it stays. The one exception
 * is when the pack admin flags it for an update by raising its revision: the next launch then replaces it once.
 *
 * Files the pack does not ship at all (JourneyMap's map data, screenshots, saves, resource packs the player
 * added) are never touched by the launcher in the first place.
 *
 * How: the checking is done by helios-core in a child process, which reads the manifest from the launcher's
 * folder. Before a check, a copy of the manifest without the kept files that should be left alone is written to
 * its own folder, and the check is pointed at that copy.
 */
const fs   = require('fs-extra')
const path = require('path')

const STATE_FILE = '.tempus-kept.json'

function isKept(module){
    const raw = module.rawModule
    return raw.type === 'File' && raw.tempus != null && raw.tempus.keep === true
}

function walk(modules, fn){
    for(const m of modules){
        fn(m)
        if(m.subModules != null && m.subModules.length > 0) walk(m.subModules, fn)
    }
}

/**
 * @param {HeliosDistribution} distro The manifest, freshly loaded.
 * @param {string} serverId The selected server.
 * @param {string} launcherDir The launcher's own folder.
 * @param {string} instanceDir The folder holding one game folder per server.
 * @param {boolean} devMode Whether the dev manifest is in use.
 * @returns {Promise<{directory: string, commit: function(): Promise<void>}>} The folder to give the file check,
 * and a function to call once the files are in place, which records the kept files' revisions.
 */
exports.prepare = async function(distro, serverId, launcherDir, instanceDir, devMode){
    const server = distro.getServerById(serverId)
    const statePath = path.join(instanceDir, serverId, STATE_FILE)
    let state = {}
    try {
        state = await fs.readJson(statePath)
    } catch(_err) {
        state = {}
    }

    const leaveAlone = new Set()
    const kept = {}
    walk(server.modules, m => {
        if(!isKept(m)) return
        const raw = m.rawModule
        const revision = Number(raw.tempus.revision) || 0
        kept[raw.id] = revision
        const applied = state[raw.id]
        // The player has it, and nothing newer has been flagged: theirs. A file that is there but was never
        // recorded (an install moved over from another launcher) counts as the player's too.
        if(fs.existsSync(m.getPath()) && (applied == null || applied >= revision)) leaveAlone.add(raw.id)
    })

    const raw = JSON.parse(JSON.stringify(distro.rawDistribution))
    const prune = modules => modules
        .filter(m => !(m.type === 'File' && leaveAlone.has(m.id)))
        .map(m => {
            if(m.subModules != null) m.subModules = prune(m.subModules)
            return m
        })
    for(const s of raw.servers){
        if(s.id === serverId) s.modules = prune(s.modules)
    }

    const directory = path.join(launcherDir, 'tempus-check')
    await fs.ensureDir(directory)
    await fs.writeJson(path.join(directory, devMode ? 'distribution_dev.json' : 'distribution.json'), raw)

    return {
        directory,
        keptCount: leaveAlone.size,
        commit: async () => {
            await fs.ensureDir(path.dirname(statePath))
            await fs.writeJson(statePath, kept)
        }
    }
}
