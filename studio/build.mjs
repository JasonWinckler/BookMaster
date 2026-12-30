import {mkdirSync,readFileSync,writeFileSync,copyFileSync} from "node:fs";
const assets=Object.fromEntries(['index.html','studio.css','studio.js','emblem.svg'].map(file=>[file,readFileSync('ui/'+file,'utf8')]));
const worker=readFileSync('worker/index.mjs','utf8');
if (!worker.includes('/*APP_ASSETS*/{}')) throw Error('UI marker missing');
mkdirSync('dist/server',{recursive:true});
mkdirSync('dist/.openai',{recursive:true});
writeFileSync('dist/server/index.js',worker.replace('/*APP_ASSETS*/{}',()=>JSON.stringify(assets)));
copyFileSync('.openai/hosting.json','dist/.openai/hosting.json');
