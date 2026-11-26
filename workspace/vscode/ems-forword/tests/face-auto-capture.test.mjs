import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as vue from 'vue';

const script=readFileSync(new URL('../src/components/auth/FaceCaptureDialog.vue',import.meta.url),'utf8')
  .match(/<script setup>([\s\S]*?)<\/script>/)[1].replace(/^import[^\n]*\n/gm,'');
function harness({ready=[],delayCamera=false,delayChallenge=false,delayProbe=false,delaySubmit=false,rateLimited=false,probeLatency=0,missingCameraOnce=false,cameraError,purpose='login'}={}) {
  const props=vue.reactive({modelValue:true,purpose,username:'synthetic-user',password:'synthetic-password'});
  const state={now:10000,token:'owner',calls:[],events:[],timeouts:new Map(),intervals:new Map(),listeners:new Map(),
    sequence:0,stopped:0,ready:[...ready],image:0,cameraRequested:false,missingCameraOnce,delays:[],dimensions:[]};
  const trackListeners=new Map();
  const track={
    readyState:'live',
    stop(){state.stopped++;this.readyState='ended'},
    addEventListener:(key,callback)=>trackListeners.set(key,callback),
    removeEventListener:(key)=>trackListeners.delete(key),
  };
  const stream={getTracks:()=>[track]};
  const doc={hidden:false,addEventListener:(k,fn)=>state.listeners.set(k,fn),removeEventListener:k=>state.listeners.delete(k),
    createElement:()=>({
      getContext:()=>state.canvasUnavailable?null:{drawImage(_video,_x,_y,width,height){state.dimensions.push([width,height])}},
      toDataURL:()=> 'synthetic-frame-'+(++state.image),
    })};
  const request=async(action,payload,options)=>{
    state.calls.push({action,payload,options});
    if(action==='identify-challenge'||action==='challenge-enroll'){
      const response={data:{challengeId:'a'.repeat(32),sequence:['front','right','left'],expiresIn:45}};
      if(delayChallenge)return new Promise(resolve=>{state.resolveChallenge=()=>resolve(response)});
      return response;
    }
    if(action==='identify-frame'||action==='frame-enroll') {
      state.now+=probeLatency;
      if(rateLimited)throw {response:{status:429}};
      if(delayProbe)return new Promise(resolve=>{state.resolveProbe=resolve});
      return {data:{ready:state.ready.length?state.ready.shift():true,message:'synthetic-pose-result'}};
    }
    if(action==='identify-login'||action==='enroll') {
      const response=action==='enroll'?{data:{enrolled:true}}:{token:'synthetic-jwt'};
      if(delaySubmit)return new Promise(resolve=>{state.resolveSubmit=()=>resolve(response)});
      return response;
    }
    throw Error('Unexpected action '+action);
  };
  const scope=vue.effectScope();
  const c=scope.run(()=>new Function('vue','injectedProps','state','doc','injectedStream','request','delayCamera','cameraError',`
    const {computed,nextTick,onBeforeUnmount:unused,ref,watch}=vue;
    const onBeforeUnmount=fn=>state.cleanup=fn;
    const defineProps=()=>injectedProps,defineEmits=()=> (...args)=>state.events.push(args);
    const getToken=()=>state.token,faceAction=request;
    const window={isSecureContext:true},document=doc,Date={now:()=>state.now};
    const navigator={mediaDevices:{getUserMedia:()=>{state.cameraRequested=true;
      if(cameraError)return Promise.reject({name:cameraError});
      if(state.missingCameraOnce){state.missingCameraOnce=false;return Promise.reject({name:'NotFoundError'})}
      return delayCamera?new Promise(resolve=>state.resolveCamera=resolve):Promise.resolve(injectedStream)}}};
    const setTimeout=(fn,delay)=>{state.delays.push(delay);const id=++state.sequence;state.timeouts.set(id,fn);return id};
    const clearTimeout=id=>state.timeouts.delete(id);
    const setInterval=fn=>{const id=++state.sequence;state.intervals.set(id,fn);return id};
    const clearInterval=id=>state.intervals.delete(id);
    ${script}
    return {start,close,stage,frames,stable,video,pauseWhenHidden,consent,error};
  `)(vue,props,state,doc,stream,request,delayCamera,cameraError));
  c.video.value={readyState:2,HAVE_CURRENT_DATA:2,videoWidth:960,videoHeight:720,play:async()=>{},srcObject:null};
  return {c,props,state,stream,doc,
    setHidden(hidden){doc.hidden=hidden;state.listeners.get('visibilitychange')?.()},
    endTrack(){track.readyState='ended';trackListeners.get('ended')?.()},
    dispose(){state.cleanup();scope.stop()},async tick(){
    state.now+=800;
    const [id,fn]=state.timeouts.entries().next().value || [];
    assert.ok(fn,'capture loop should have exactly one scheduled probe');
    state.timeouts.delete(id); return fn();
  }};
}
test('automatic guidance collects stable poses in server order and submits once without clicks',async()=>{
  const h=harness();try {
    await h.c.start();
    for(let i=0;i<6;i++)await h.tick();
    const probes=h.state.calls.filter(r=>r.action==='identify-frame');
    assert.deepEqual(probes.map(r=>r.payload.step),[0,0,1,1,2,2]);
    assert.ok(probes.slice(2).every(r=>r.payload.referenceFrame===probes[1].payload.frame));
    assert.ok(h.state.calls.every(r=>!('username' in r.payload)),'account discovery never sends the typed account');
    const submits=h.state.calls.filter(r=>r.action==='identify-login');
    assert.equal(submits.length,1);assert.equal(submits[0].payload.frames.length,3);
    assert.equal(new Set(submits[0].payload.frames).size,3);
    assert.equal(h.state.events.filter(e=>e[0]==='verified').length,1);
    assert.equal(h.state.timeouts.size,0);assert.equal(h.state.intervals.size,0);assert.equal(h.state.stopped,1);
  } finally {h.dispose()}
});

test('probe cadence includes processing time instead of adding another full wait',async()=>{
  const h=harness({probeLatency:500});try{
    await h.c.start();assert.equal(h.state.delays[0],200);
    await h.tick();assert.equal(h.state.delays[1],300);
    assert.equal(h.c.frames.value.length,0,'one frame is never enough to advance');
  }finally{h.dispose()}
});
test('a failed pose resets stability and cannot advance on isolated ready frames',async()=>{
  const h=harness({ready:[true,false,true,true]});try{
    await h.c.start();await h.tick();await h.tick();await h.tick();
    assert.equal(h.c.frames.value.length,0);
    await h.tick();assert.equal(h.c.frames.value.length,1);
    assert.equal(h.state.calls.filter(r=>r.action==='identify-login').length,0);
  }finally{h.dispose()}
});
test('closing while a probe is in flight discards its response and stops the camera',async()=>{
  const h=harness({delayProbe:true});try{
    await h.c.start();const pending=h.tick();h.c.close();
    h.state.resolveProbe({data:{ready:true,message:'late response'}});await pending;
    assert.equal(h.c.frames.value.length,0);assert.equal(h.state.timeouts.size,0);assert.equal(h.state.stopped,1);
    assert.equal(h.state.calls.filter(r=>r.action==='identify-login').length,0);
  }finally{h.dispose()}
});
test('closing while the final login is in flight cancels the request and ignores late success', async () => {
  const h = harness({ delaySubmit: true });
  try {
    await h.c.start();
    for (let index = 0; index < 5; index++) await h.tick();
    const pending = h.tick();
    await Promise.resolve();
    assert.equal(h.c.stage.value, 'submitting');
    assert.equal(h.state.stopped, 1);
    const { action, options } = h.state.calls.at(-1);
    assert.equal(action, 'identify-login');
    assert.equal(options.signal?.aborted, false);
    h.c.close();
    assert.equal(options.signal.aborted, true);
    h.state.resolveSubmit();
    await pending;
    assert.equal(h.state.events.some(([name]) => name === 'verified'), false);
  } finally {
    h.dispose();
  }
});
test('enrollment requires consent and rejects a final response for a replaced owner', async () => {
  const h = harness({ purpose: 'enroll', delaySubmit: true });
  try {
    await h.c.start();
    assert.equal(h.state.calls.length, 0);
    h.c.consent.value = true;
    await h.c.start();
    for (let index = 0; index < 5; index++) await h.tick();
    const pending = h.tick();
    await Promise.resolve();
    const { action, payload } = h.state.calls.at(-1);
    assert.equal(action, 'enroll');
    assert.equal(payload.consent, true);
    assert.equal(payload.frames.length, 3);
    h.state.token = 'new-owner';
    h.state.resolveSubmit();
    await pending;
    assert.equal(h.state.events.some(([name]) => name === 'verified'), false);
    assert.equal(h.c.stage.value, 'expired');
    assert.match(h.c.error.value, /登录会话已变化/);
  } finally {
    h.dispose();
  }
});
test('camera permission refusal gives purpose-specific recovery guidance', async () => {
  for (const purpose of ['login', 'enroll']) {
    const h = harness({ purpose, cameraError: 'NotAllowedError' });
    try {
      h.c.consent.value = true;
      await h.c.start();
      assert.equal(h.c.stage.value, 'ready');
      assert.match(h.c.error.value, /允许.*重试/);
      assert.equal(h.c.error.value.includes('密码登录'), purpose === 'login');
      assert.equal(h.state.timeouts.size, 0);
    } finally {
      h.dispose();
    }
  }
});
test('late camera permission cannot restart a closed capture session',async()=>{
  const h=harness({delayCamera:true});try{
    const pending=h.c.start();for(let i=0;i<5;i++)await Promise.resolve();
    assert.ok(h.state.cameraRequested);h.c.close();h.state.resolveCamera(h.stream);await pending;
    assert.equal(h.c.stage.value,'ready');assert.equal(h.state.stopped,1);assert.equal(h.state.timeouts.size,0);
  }finally{h.dispose()}
});
test('a camera setup retry reuses only an unused challenge for the current session', async () => {
  for (const { wait, owner, expectedChallenges } of [
    { wait: 0, owner: 'owner', expectedChallenges: 1 },
    { wait: 16_000, owner: 'owner', expectedChallenges: 2 },
    { wait: 0, owner: 'new-owner', expectedChallenges: 2 },
  ]) {
    const h = harness({ missingCameraOnce: true });
    try {
      await h.c.start();
      assert.equal(h.c.stage.value, 'ready');
      h.state.now += wait;
      h.state.token = owner;
      await h.c.start();
      assert.equal(h.c.stage.value, 'capture');
      assert.equal(h.state.calls.filter(({ action }) => action === 'identify-challenge').length, expectedChallenges);
    } finally {
      h.dispose();
    }
  }
});
test('hiding during challenge preparation aborts it before opening the camera',async()=>{
  const h=harness({delayChallenge:true});try{
    const pending=h.c.start();
    h.setHidden(true);
    h.setHidden(false);
    h.state.resolveChallenge();
    await pending;
    assert.equal(h.c.stage.value,'expired');
    assert.equal(h.state.calls[0].options.signal.aborted,true);
    assert.equal(h.state.cameraRequested,false);
    assert.equal(h.state.timeouts.size,0);
  }finally{h.dispose()}
});
test('hiding during the browser permission prompt discards a late camera stream',async()=>{
  const h=harness({delayCamera:true});try{
    const pending=h.c.start();for(let i=0;i<5;i++)await Promise.resolve();
    assert.ok(h.state.cameraRequested);
    h.setHidden(true);
    h.setHidden(false);
    h.state.resolveCamera(h.stream);
    await pending;
    assert.equal(h.c.stage.value,'expired');
    assert.equal(h.state.stopped,1);
    assert.equal(h.state.timeouts.size,0);
    assert.equal(h.state.intervals.size,0);
  }finally{h.dispose()}
});
test('a disconnected camera during a probe releases the preview and ignores its response',async()=>{
  const h=harness({delayProbe:true});try{
    await h.c.start();const pending=h.tick();
    h.endTrack();
    h.state.resolveProbe({data:{ready:true,message:'late response'}});await pending;
    assert.equal(h.c.stage.value,'expired');
    assert.equal(h.c.video.value.srcObject,null);
    assert.equal(h.state.stopped,1);
    assert.equal(h.state.calls.at(-1).options.signal.aborted,true);
    assert.equal(h.state.timeouts.size,0);
    assert.equal(h.c.frames.value.length,0);
  }finally{h.dispose()}
});
test('portrait and landscape previews wait for a current frame and cap their longest edge',async()=>{
  for(const [width,height] of [[480,1920],[1920,480]]) {
    const h=harness();try{
      await h.c.start();
      Object.assign(h.c.video.value,{videoWidth:width,videoHeight:height,readyState:1});
      await h.tick();
      assert.equal(h.state.calls.length,1);
      h.c.video.value.readyState=2;
      await h.tick();
      assert.deepEqual(h.state.dimensions,[width<height?[240,960]:[960,240]]);
      assert.equal(h.state.calls.at(-1).action,'identify-frame');
    }finally{h.dispose()}
  }
});
test('a failed local frame capture offers a restart without uploading a frame',async()=>{
  const h=harness();try{
    await h.c.start();
    h.state.canvasUnavailable=true;
    await h.tick();
    assert.equal(h.c.stage.value,'expired');
    assert.equal(h.state.calls.length,1);
    assert.equal(h.state.stopped,1);
    assert.equal(h.state.timeouts.size,0);
  }finally{h.dispose()}
});
test('hidden, expired and replaced-owner sessions stop before sending more frames',async()=>{
  for(const condition of ['hidden','expired','owner']){
    const h=harness();try{
      await h.c.start();
      if(condition==='hidden')h.doc.hidden=true;
      if(condition==='expired')h.state.now+=45001;
      if(condition==='owner')h.state.token='another-owner';
      await h.tick();
      assert.equal(h.c.stage.value,'expired');assert.equal(h.state.stopped,1);
      assert.equal(h.state.calls.filter(r=>r.action==='identify-frame'||r.action==='identify-login').length,0);
    }finally{h.dispose()}
  }
});
test('shared-service rate limits back off instead of aborting after three responses',async()=>{
  const h=harness({rateLimited:true});try {
    await h.c.start();for(let i=0;i<5;i++)await h.tick();
    assert.equal(h.c.stage.value,'capture');assert.equal(h.c.frames.value.length,0);
    assert.equal(h.state.timeouts.size,1);assert.equal(h.state.stopped,0);
  }finally{h.dispose()}
});
