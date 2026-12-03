import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash, randomUUID} from 'node:crypto';
import {mkdir, mkdtemp, rm, rmdir, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';

const official=process.argv[2] || 'http://127.0.0.1:5418';
const origin=new URL(official);
assert(origin.protocol==='http:' && ['127.0.0.1','localhost'].includes(origin.hostname));
assert(['5418','5181'].includes(origin.port));
const evidence=process.argv[3];
assert(evidence,'Provide a private local evidence directory');
const key='s2-lb-'+randomUUID().slice(0,8);
const containers=new Set(), networks=new Set();
const deployed='stage2-mes-production-gateway-1';
const tmp=await mkdtemp(path.join(tmpdir(),key));
function docker(args, input) {
  return execFileSync('docker',args,{input, encoding:'utf8', timeout:25000,windowsHide:true,stdio:['pipe','pipe','pipe']}).trim();
}
const image=docker(['inspect','--format','{{.Image}}',deployed]);
const source=docker(['exec',deployed,'cat','/etc/nginx/conf.d/default.conf']);
const digest=text=>createHash('sha256').update(text).digest('hex');
const digestBefore=digest(docker(['exec',deployed,'cat','/etc/nginx/conf.d/default.conf']));
assert.equal(digest(source.trim()),digestBefore);
const results={verifiedAt:'',ingress:official,upstreams:['app-a:8088','app-b:8088'],image,productionConfigSha256:digestBefore,roundRobin:[],leastConnections:null,ipHash:[]};
let token='';
const nodes=['app-a','app-b'];
async function request(origin,endpoint,{method='GET',body,bearer=token}={}) {
  const res=await fetch(origin+endpoint,{method,signal:AbortSignal.timeout(10000),headers:{
    ...(bearer?{Authorization:'Bearer '+bearer}:{}),...(body?{'Content-Type':'application/json'}:{}),
  },body:body?JSON.stringify(body):undefined});
  const data=await res.json();
  assert.equal(res.status,200,endpoint+' HTTP');
  assert.equal(data.code,200,endpoint+' business status');
  const instance=res.headers.get('x-mes-instance');
  assert(nodes.includes(instance));
  return {data,instance,id:res.headers.get('x-request-id')};
}
async function makeGate(mode) {
  const container=key+'-'+mode;
  const conf=source.replace('upstream stage2_app {','upstream stage2_app {\n    '+mode+';')
    .replace("request=$request_id method=", "src=$remote_addr request=$request_id method=");
  const local=path.join(tmp,mode+'.conf');
  await writeFile(local,conf);
  const configNetwork='stage2-mes-production_default';
  const includePath=path.join(tmp,'dify.inc');
  await writeFile(includePath,docker(['exec',deployed,'cat','/etc/nginx/conf.d/dify.inc']));
  const volumes=[[local,'/etc/nginx/conf.d/default.conf'],[includePath,'/etc/nginx/conf.d/dify.inc']];
  docker(['run','-d','--name',container,'--network',configNetwork,'--publish','127.0.0.1::8080','--memory','60m',
    ...volumes.flatMap(([src,target])=>['--mount','type=bind,source='+src+',target='+target+',readonly']),
    '--entrypoint','sh',image,'-c',"sed -i 's/worker_processes .*/worker_processes 1;/' /etc/nginx/nginx.conf && exec nginx -g 'daemon off;'"]);
  containers.add(container);
  const addr=docker(['port',container,'8080/tcp']);
  assert.match(addr,/^127\.0\.0\.1:\d+$/);
  const base='http://'+addr;
  for (let i=0;i<24;i++) {
    const ready=await fetch(base+'/_gateway-ready',{signal:AbortSignal.timeout(1000)}).catch(()=>null);
    if (ready?.ok && (await ready.text()).trim()==='ready') return {container,base,configSha256:digest(conf)};
    await delay(250);
  }
  throw Error('Probe gateway did not become ready');
}
function removeContainer(name){docker(['rm','-f',name]);containers.delete(name);}
async function least() {
  const {container,base,configSha256}=await makeGate('least_conn');
  const {data}=await request(base,'/api/dashboard/course-live-ticket',{method:'POST'});
  const socket=new WebSocket(base.replace('http:','ws:')+'/api/dashboard/course-live?ticket='+encodeURIComponent(data.data.ticket));
  try{
    const held=await new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>reject(Error('Missing WebSocket confirmation')),10000);
      socket.addEventListener('message',e=>{const m=JSON.parse(e.data);if(m.type==='connected'){clearTimeout(timer);resolve(m.instance);}});
      socket.addEventListener('error',()=>{clearTimeout(timer);reject(Error('WebSocket handshake failed'));},{once:true});
    });
    assert(nodes.includes(held));
    const reads=[];
    for(let i=0;i<8;i++){assert.equal(socket.readyState,WebSocket.OPEN);const x=await request(base,'/api/auth/info');reads.push({instance:x.instance,requestId:x.id});}
    assert(reads.every(r=>r.instance!==held));
    const closed=new Promise(resolve=>socket.addEventListener('close',resolve,{once:true}));socket.close();await Promise.race([closed,delay(1500)]);
    const released=[];
    for(let i=0;i<6;i++){const x=await request(base,'/api/auth/info');released.push(x.instance);}
    assert.equal(new Set(released).size,2);
    return {heldWebSocketNode:held,authenticatedShortReads:reads,nodesAfterClosing:released,configSha256};
  } finally {if(socket.readyState===WebSocket.OPEN)socket.close();removeContainer(container);}
}
async function hash() {
  const {container,configSha256}=await makeGate('ip_hash');
  const trials=[];
  try {
    for(let i=0;i<10;i++){
      const network=key+'-src-'+i;
      docker(['network','create','--internal',network]);networks.add(network);
      docker(['network','connect','--alias','hash-probe',network,container]);
      const client=key+'-client-'+i;
      const script='set -eu; read -r t; for i in 1 2 3 4; do wget -qS -O /dev/null --header="Host: localhost" --header="Authorization: Bearer $t" http://hash-probe:8080/api/auth/info 2>&1; done';
      containers.add(client);
      const output=docker(['run','--rm','--name',client,'-i','--memory','30m','--network',network,'--entrypoint','sh',image,'-c',script],token+'\n');
      containers.delete(client);
      const records=[...output.matchAll(/X-MES-Instance:\s*(app-[ab])/gi)].map(x=>x[1]);
      assert.equal(records.length,4);assert.equal(new Set(records).size,1);
      const ids=[...output.matchAll(/X-Request-ID:\s*([a-f\d-]+)/gi)].map(x=>x[1]);assert.equal(ids.length,4);
      const lines=docker(['logs',container]).split(/\r?\n/);
      const peer=new Set(ids.map(id=>{const log=lines.find(l=>l.includes('request='+id+' '));assert(log);assert(log.includes('instance='+records[0]));return log.match(/src=([\d.]+)\s/)[1];}));
      assert.equal(peer.size,1);
      trials.push({source:[...peer][0],subnet:docker(['network','inspect','--format','{{(index .IPAM.Config 0).Subnet}}',network]),instance:records[0],requests:ids});
      if(trials.length>=3 && new Set(trials.map(t=>t.instance)).size===2) break;
    }
    assert.equal(new Set(trials.map(t=>t.instance)).size,2);
    assert.equal(new Set(trials.map(t=>t.source.split('.').slice(0,3).join('.'))).size,trials.length);
    return {configSha256,actualSources:trials};
  }finally{removeContainer(container);}
}
try {
  const pass=process.env.RUNTIME_LOGIN_PASSWORD;
  assert(pass,'Supply the authorized local runtime login password');
  const username=process.env.RUNTIME_LOGIN_USERNAME || 'admin';
  const login=await request(official,'/api/auth/login',{method:'POST',body:{username,password:pass}});
  token=login.data.token;assert(token);
  for(let i=0;i<8;i++){const x=await request(official,'/api/auth/info');results.roundRobin.push({instance:x.instance,requestId:x.id});}
  assert.equal(new Set(results.roundRobin.map(x=>x.instance)).size,2);
  results.leastConnections=await least();
  results.ipHash=await hash();
} finally {
  for(const c of [...containers].reverse()){try{docker(['rm','-f',c]);}catch{}}
  for(const n of [...networks].reverse()) docker(['network','rm',n]);
  if(token) await request(official,'/api/auth/logout',{method:'POST'});
  for (const mode of ['least_conn','ip_hash']) await rm(path.join(tmp, mode+'.conf'),{force:true});
  await rm(path.join(tmp,'dify.inc'),{force:true});
  await rmdir(tmp);
}
assert.equal(digest(docker(['exec',deployed,'cat','/etc/nginx/conf.d/default.conf'])),digestBefore);
assert.equal(docker(['ps','-a','--filter','name='+key,'--format','{{.Names}}']),'');
assert.equal(docker(['network','ls','--filter','name='+key,'--format','{{.Name}}']),'');
results.cleanup={containersRemaining:0,networksRemaining:0,liveConfigUnchanged:true};
results.verifiedAt=new Date().toISOString();
await mkdir(evidence,{recursive:true});
await writeFile(path.join(evidence,origin.port+'-native-load-balancing.json'),JSON.stringify(results,null,2)+'\n');
console.log(JSON.stringify({held:results.leastConnections.heldWebSocketNode,otherReads:8,ipSources:results.ipHash.actualSources,cleanup:results.cleanup}));
