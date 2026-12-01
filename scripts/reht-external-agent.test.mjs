import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { connect } from "./reht-external-agent.mjs";
const events = ["RUN_STARTED","TEXT_MESSAGE_START","TEXT_MESSAGE_CONTENT","TEXT_MESSAGE_END","RUN_FINISHED"];
const env = { OPENBOT_ORIGIN:"http://127.0.0.1:3001",OPENBOT_AGENT_ENDPOINT:"https://agent.example/ag-ui",
  OPENBOT_API_KEY:"openbot-test",OPENBOT_AGENT_TOKEN:"agent-test",OPENBOT_REGISTRATION_KEY:"stable-key" };
const fake = (body, status=200) => new Response(JSON.stringify(body),{status});
test("probe uses authenticated API and does not register",async()=>{
  const calls=[];
  const result=await connect(env,{fetchImpl:async(url,opts)=>{
    calls.push([url,opts]);return fake({ok:true,events,reason:null});
  }});
  assert.equal(calls.length,1);
  assert.match(calls[0][0],/\/api\/v2\/organizations\/default\/bots\/test-connection$/);
  assert.equal(calls[0][1].headers.authorization,"Bearer openbot-test");
  assert.equal(calls[0][1].redirect,"error");
  assert.deepEqual(JSON.parse(calls[0][1].body),{endpoint:env.OPENBOT_AGENT_ENDPOINT,headers:{Authorization:"Bearer agent-test"}});
  assert.deepEqual(result,{connected:true,registered:false,events});
});
test("private authenticated registration after preflight uses stable idempotency",async()=>{
  const calls=[];
  const result=await connect(env,{register:true,fetchImpl:async(url,opts)=>{
    calls.push([url,opts]);
    return calls.length===1?fake({ok:true,events}):fake({bot:{id:"bot-1",endpoint:env.OPENBOT_AGENT_ENDPOINT,visibility:"private",hasAuth:true}},201);
  }});
  assert.equal(calls.length,2);
  assert.equal(calls[1][1].headers["Idempotency-Key"],"stable-key");
  const body=JSON.parse(calls[1][1].body);
  assert.equal(body.visibility,"private");assert.equal(body.auth.value,"Bearer agent-test");
  assert.deepEqual(result,{connected:true,registered:true,botId:"bot-1"});
});
test("failed or incomplete AG-UI stream never registers",async()=>{
  for(const result of [{ok:false,events:[]},{ok:true,events:["RUN_STARTED","RUN_ERROR"]},{ok:true,events:["RUN_STARTED","RUN_FINISHED"]}]){
    let count=0;
    await assert.rejects(connect(env,{register:true,fetchImpl:async()=>{count++;return fake(result);}}),/AGUI_CONNECTION_FAILED/);
    assert.equal(count,1);
  }
});
test("bad credentials and unsafe addresses fail before network",async()=>{
  for(const config of [{OPENBOT_API_KEY:""},{OPENBOT_AGENT_TOKEN:""},{OPENBOT_ORIGIN:"http://external.example"},{OPENBOT_AGENT_ENDPOINT:"https://user:pass@agent.example/"},{OPENBOT_REGISTRATION_KEY:""}]){
    await assert.rejects(connect({...env,...config},{register:true,fetchImpl:async()=>assert.fail("network")}));
  }
});
test("HTTP rejection and unverifiable registration fail closed",async()=>{
  await assert.rejects(connect(env,{fetchImpl:async()=>fake({},401)}),/OPENBOT_HTTP_401/);
  let count=0;
  await assert.rejects(connect(env,{register:true,fetchImpl:async()=>++count===1?fake({ok:true,events}):fake({id:"bot-1"})}),/REGISTRATION_NOT_VERIFIED/);
});
test("real local HTTP transport; redirects refused",async()=>{
  let redirect=false;
  const server=createServer(async(req,res)=>{
    let raw="";for await(const chunk of req) raw+=chunk;
    if(redirect){res.writeHead(307,{location:"http://127.0.0.1:"+server.address().port+"/elsewhere"}).end();return;}
    const body=JSON.parse(raw);
    if(req.headers.authorization!=="Bearer openbot-test"||body.headers.Authorization!=="Bearer agent-test"){res.writeHead(401).end();return;}
    res.writeHead(200,{"content-type":"application/json"}).end(JSON.stringify({ok:true,events,reason:null}));
  });
  await new Promise(r=>server.listen(0,"127.0.0.1",r));
  try{
    const local={...env,OPENBOT_ORIGIN:"http://127.0.0.1:"+server.address().port};
    assert.equal((await connect(local)).connected,true);
    redirect=true;
    await assert.rejects(connect(local));
  }finally{server.closeAllConnections();await new Promise(r=>server.close(r));}
});
