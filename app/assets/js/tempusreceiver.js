/**
 * Tempus: the process that checks the game's files before a launch.
 *
 * helios-core's own check reads and hashes every file of the game, one after another, on every launch: about
 * 1.6 GB of pack files and thousands of Minecraft's own. This runs the same check with three differences:
 *
 *  - A file that passed before is only looked up, not read again, as long as its size and dates are unchanged.
 *    What passed is kept in checked.json. Once a week everything is read in full again.
 *  - Files that do have to be read are read several at a time.
 *  - The progress bar follows the files instead of jumping between five steps.
 *
 * It is started in place of helios-core's ReceiverExecutor (see tempusrepair.js) and hands over to it once the
 * functions below are in place.
 */
const crypto = require('crypto')
const fs     = require('fs-extra')
const path   = require('path')

// helios-core only lets its main parts be required by name, so these are found from its main file.
const helios = file => path.join(path.dirname(require.resolve('helios-core')), file)
const FileUtils      = require(helios('common/util/FileUtils'))
const DownloadEngine = require(helios('dl/DownloadEngine'))
const Receivers      = require(helios('dl/receivers/FullRepairReceiver'))

const AT_ONCE = 8
const FULL_CHECK_EVERY = 7 * 24 * 60 * 60 * 1000

/** Files that passed: path -> [size, modified, changed, "algo:hash"]. */
let passed = {}
let fullCheckAt = 0
let cacheFile = null

/** While true, a check only notes down what it was asked about; the answers are worked out together afterwards. */
let collecting = false
let wanted = []
const answers = new Map()

const keyOf = (file, algo, hash) => `${file}|${algo}:${hash}`

function hashFile(file, algo){
    return new Promise((resolve, reject) => {
        const hash = crypto.createHash(algo)
        const input = fs.createReadStream(file, { highWaterMark: 1024 * 1024 })
        input.on('error', reject)
        input.on('data', chunk => hash.update(chunk))
        input.on('close', () => resolve(hash.digest('hex')))
    })
}

async function check(file, algo, hash){
    let stat
    try {
        stat = await fs.stat(file)
    } catch(_err) {
        delete passed[file]
        return false
    }
    if(hash == null) return true
    const mark = [stat.size, stat.mtimeMs, stat.ctimeMs, `${algo}:${hash}`]
    const known = passed[file]
    if(known != null && known.length === mark.length && known.every((v, i) => v === mark[i])) return true
    let ok = false
    try {
        ok = (await hashFile(file, algo)) === hash
    } catch(err) {
        console.log(`Could not read ${file}: ${err.message}`)
    }
    if(ok) passed[file] = mark
    else delete passed[file]
    return ok
}

FileUtils.validateLocalFile = async (file, algo, hash) => {
    if(collecting){
        wanted.push({ file, algo, hash })
        return true
    }
    const key = keyOf(file, algo, hash)
    if(answers.has(key)) return answers.get(key)
    return check(file, algo, hash)
}

async function pool(items, work){
    let next = 0
    const worker = async () => {
        while(next < items.length) await work(items[next++])
    }
    await Promise.all(Array.from({ length: Math.min(AT_ONCE, items.length) }, worker))
}

async function load(file){
    cacheFile = file
    passed = {}
    fullCheckAt = 0
    try {
        const saved = await fs.readJson(file)
        const age = Date.now() - saved.fullCheckAt
        if(saved.version === 1 && age >= 0 && age < FULL_CHECK_EVERY){
            passed = saved.files
            fullCheckAt = saved.fullCheckAt
        }
    } catch(_err) {
        // None yet, or not readable: everything is read in full.
    }
    if(fullCheckAt === 0) fullCheckAt = Date.now()
}

async function save(){
    if(cacheFile == null) return
    try {
        await fs.writeJson(cacheFile + '.new', { version: 1, fullCheckAt, files: passed })
        await fs.move(cacheFile + '.new', cacheFile, { overwrite: true })
    } catch(err) {
        console.log(`Could not save the list of checked files: ${err.message}`)
    }
}

class TempusReceiver extends Receivers.FullRepairReceiver {

    async validate(message){
        await load(path.join(message.launcherDirectory, 'checked.json'))
        const started = Date.now()
        const send = process.send.bind(process)

        // First pass: helios-core goes through its lists and only says which files it wants checked.
        process.send = () => true
        collecting = true
        wanted = []
        try {
            await super.validate(message)
        } finally {
            collecting = false
            process.send = send
        }

        // All of them together, with the progress bar following along.
        const jobs = new Map(wanted.map(w => [keyOf(w.file, w.algo, w.hash), w]))
        const list = [...jobs.entries()]
        let done = 0, shown = -1
        await pool(list, async ([key, w]) => {
            answers.set(key, await check(w.file, w.algo, w.hash))
            const percent = Math.trunc(++done / list.length * 100)
            if(percent !== shown){
                shown = percent
                process.send({ response: 'validateProgress', percent })
            }
        })

        // Second pass: the same lists, now with the answers, to collect what has to be downloaded.
        const missing = []
        for(const processor of this.processors){
            for(const assets of Object.values(await processor.validate(async () => {}))) missing.push(...assets)
        }
        this.assets = missing
        answers.clear()
        await save()
        console.log(`Checked ${list.length} files in ${Date.now() - started} ms, ${missing.length} to download.`)
        process.send({ response: 'validateComplete', invalidCount: missing.length })
    }

    async download(message){
        await super.download(message)
        await save()
    }
}
Receivers.FullRepairReceiver = TempusReceiver

/** helios-core's queue copies its whole list of totals for every file it adds, which crawls with thousands of files. */
DownloadEngine.downloadQueue = async (assets, onProgress) => {
    const totals = {}
    for(const a of assets) totals[a.id] = 0
    let received = 0
    await pool(assets, async asset => {
        await DownloadEngine.downloadFile(asset.url, asset.path, ({ transferred }) => {
            received += transferred - totals[asset.id]
            totals[asset.id] = transferred
            onProgress(received)
        })
        // Checked while the rest downloads, so the next launch does not have to read it.
        if(!await check(asset.path, asset.algo, asset.hash)) console.log(`${asset.id} does not match after downloading.`)
    })
    return totals
}

require(helios('dl/receivers/ReceiverExecutor'))
