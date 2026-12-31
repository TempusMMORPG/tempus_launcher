/**
 * Tempus: helios-core's file check and download, run by our own faster process (tempusreceiver.js).
 */
const { fork } = require('child_process')
const path     = require('path')

const { FullRepair } = require('helios-core/dl')

function print(colour){
    return data => `${data}`.trim().split('\n').forEach(line => console.log(`\x1b[${colour}m[_]\x1b[0m ${line}`))
}

class TempusRepair extends FullRepair {

    spawnReceiver(){
        if(this.receiver != null) throw new Error('Receiver already spawned!')
        this.receiver = fork(path.join(__dirname, 'tempusreceiver.js'), [this.receiverName()], {
            stdio: 'pipe',
            env: { ...process.env, UV_THREADPOOL_SIZE: '8' }
        })
        this.receiver.stdout.setEncoding('utf8')
        this.receiver.stdout.on('data', print(32))
        this.receiver.stderr.setEncoding('utf8')
        this.receiver.stderr.on('data', print(31))
    }
}

module.exports = TempusRepair
