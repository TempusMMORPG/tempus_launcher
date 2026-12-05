// Loads a built distribution.json the way the launcher does and lists what it would check.
const { HeliosDistribution } = require('helios-core/common')
const { DistributionIndexProcessor } = require('helios-core/dl')
const raw = require(require('path').resolve(process.argv[2]))
;(async () => {
    const d = new HeliosDistribution(raw, '/tmp/tl-common', '/tmp/tl-inst')
    const s = d.getMainServer()
    const walk = (ms, depth = 0) => ms.forEach(m => {
        console.log(' '.repeat(depth * 2) + m.rawModule.type.padEnd(16) + m.getPath().replace('/tmp/tl-', ''))
        if(m.hasSubModules()) walk(m.subModules, depth + 1)
    })
    walk(s.modules)
    const p = new DistributionIndexProcessor('/tmp/tl-common', d, s.rawServer.id)
    const res = await p.validate(async () => {})
    console.log('files to download on a fresh install:', res.distribution.length)
})().catch(e => { console.error(e); process.exit(1) })
