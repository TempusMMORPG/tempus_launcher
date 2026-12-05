const path=require('path'), fs=require('fs-extra')
const { HeliosDistribution } = require('helios-core/common')
const keep=require('../../app/assets/js/tempuskeep.js')
;(async()=>{
  const root='/tmp/keeptest/data'; await fs.remove(root)
  const raw={version:'1',rss:'',servers:[{id:'S',name:'n',description:'',icon:'',version:'1',address:'a',minecraftVersion:'1.21.1',mainServer:true,autoconnect:true,modules:[
    {id:'options.txt',name:'o',type:'File',artifact:{size:1,MD5:'x',url:'u',path:'options.txt'},tempus:{keep:true,revision:1}},
    {id:'cfg',name:'c',type:'File',artifact:{size:1,MD5:'x',url:'u',path:'config/a.json'}}]}]}
  const mk=()=>new HeliosDistribution(raw, root+'/common', root+'/inst')
  const ids=async d=>(await fs.readJson(d+'/distribution.json')).servers[0].modules.map(m=>m.id).join(',')
  let p=await keep.prepare(mk(),'S',root+'/l',root+'/inst',false); console.log('1 fresh install   ->',await ids(p.directory))
  await fs.outputFile(root+'/inst/S/options.txt','mine'); await p.commit()
  p=await keep.prepare(mk(),'S',root+'/l',root+'/inst',false); console.log('2 player has file  ->',await ids(p.directory))
  raw.servers[0].modules[0].tempus.revision=2
  p=await keep.prepare(mk(),'S',root+'/l',root+'/inst',false); console.log('3 flagged update   ->',await ids(p.directory)); await p.commit()
  p=await keep.prepare(mk(),'S',root+'/l',root+'/inst',false); console.log('4 after the update ->',await ids(p.directory))
})().catch(e=>{console.error(e);process.exit(1)})
