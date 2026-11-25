import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { migrateGuildFoundation } from '../database/migrations/guild-foundation';
import { migrateGuildAuth } from '../database/migrations/guild-auth';
import { issueGuildSession, type GuildAuthSettings } from '../guild/auth';

async function main() {
 const directory=fs.mkdtempSync(path.join(os.tmpdir(),'dc-guild-auth-http-'));
 const cwd=process.cwd();
 const db=new DatabaseSync(':memory:');
 let server:import('node:http').Server|undefined;
 try {
  process.chdir(directory);
  Object.assign(process.env,{NODE_ENV:'development',AUTH_BYPASS:'false',JWT_SECRET:'synthetic-podcast-secret',GOOGLE_CLIENT_ID:'fixture-client',DISABLE_BACKGROUND_WORKERS:'true',SQLITE_PATH:path.join(directory,'unused.sqlite'),GUILD_STORAGE_ROOT:directory,FEED_BASE_LINK:'https://fixture.invalid',FEED_AUDIO_BASE:'https://fixture.invalid/audio',FEED_IMAGE_BASE:'https://fixture.invalid/images',FEED_TITLE:'Fixture',FEED_DESCRIPTION:'Fixture',FEED_SITE:'https://fixture.invalid'});
  const [{default:express},{createGuildRouter},{createGuildAuthRouter},{signAccessToken}]=await Promise.all([import('express'),import('../routes/guild.routes.js'),import('../routes/guild-auth.routes.js'),import('../auth/auth.service.js')]);
  migrateGuildFoundation(db);migrateGuildAuth(db);
  const settings:GuildAuthSettings={allowedOrigins:['https://guild.invalid'],sessionSeconds:3600,telegram:{clientId:'',clientSecret:''},google:{clientId:'',clientSecret:''}};
  for(const [id,role] of [['owner','guilder'],['other','guilder'],['admin','admin'],['pending','pending']])db.prepare('INSERT INTO guild_members(id,display_name,slug,role,status) VALUES(?,?,?,?,?)').run(id!,id!,id!,role!,'active');
  const tokens=Object.fromEntries(['owner','other','admin','pending'].map(id=>[id,issueGuildSession(db,id,settings).token]));
  const podcast=signAccessToken({email:'operator@example.invalid'});
  for(const [id,shared] of [['private',0],['shared',1]]){
   fs.writeFileSync(path.join(directory,id!+'.png'),'synthetic-proof');
   db.prepare("INSERT INTO guild_files(id,storage_key,original_name,mime_type,byte_count,sha256,visibility,status) VALUES(?,?,?,'image/png',15,?,'private','ready')").run(id!,id!+'.png',id!+'.png','a'.repeat(64));
   db.prepare("INSERT INTO guild_health_submissions(id,member_id,day,photo_file_id,shared,kind) VALUES(?,'owner',?,?,?,'fruit')").run(id!,'2026-11-'+(shared?'25':'24'),id!,shared!);
  }
  const app=express();app.use(express.json());app.use('/v1/guild',createGuildRouter(()=>db));app.use('/v1/guild',createGuildAuthRouter(()=>db,settings));
  server=app.listen(0,'127.0.0.1');await new Promise<void>(resolve=>server!.once('listening',resolve));
  const address=server.address();assert.ok(address&&typeof address==='object');const base=`http://127.0.0.1:${address.port}/v1/guild`;
  const get=(route:string,token?:string,method='GET')=>fetch(base+route,{method,headers:token?{Authorization:'Bearer '+token}:{}});
  assert.equal((await get('/me')).status,401);
  assert.equal((await get('/me',podcast)).status,401);
  assert.equal((await get('/me',tokens.owner)).status,200);
  assert.equal((await get('/admin/schema',tokens.admin)).status,401,'Guild admin must not become podcast admin');
  assert.equal((await get('/admin/schema',podcast)).status,200);
  for(const [file,who,status] of [['private','owner',200],['private','other',404],['private','admin',200],['private','pending',404],['shared','other',200],['shared','pending',404]]){
   const response=await get('/files/'+file,tokens[who!]);assert.equal(response.status,Number(status),`${who}/${file}`);if(status===200){assert.equal(response.headers.get('x-content-type-options'),'nosniff');assert.match(response.headers.get('cache-control')??'',/no-store/);}
  }
  assert.equal((await get('/auth/logout',tokens.owner,'POST')).status,204);
  assert.equal((await get('/me',tokens.owner)).status,401);
  db.exec("UPDATE guild_members SET status='blocked' WHERE id='other'");
  assert.equal((await get('/files/shared',tokens.other)).status,401);
  console.log('Guild HTTP verified: separate podcast/member credentials, private/shared proof authorization, blocked members and logout revocation.');
 } finally {
  if(server)await new Promise<void>((resolve,reject)=>server!.close(error=>error?reject(error):resolve()));
  db.close();process.chdir(cwd);fs.rmSync(directory,{recursive:true,force:true});
 }
}
main().catch(error=>{console.error(error);process.exitCode=1;});
