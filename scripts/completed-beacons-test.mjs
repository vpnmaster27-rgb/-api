import assert from 'node:assert/strict';
import { completedBeaconReports } from '../src/beaconReports.js';
import { keepTask } from '../src/taskRetention.js';

const now=Date.parse('2026-12-23T10:00:00+08:00');
const cutoff=Date.parse('2024-12-23T10:00:00+08:00');
const history=[];
for(const [cycle,at] of [[1,cutoff],[2,cutoff+1],[3,now-5000]]) {
  history.push({cycle,type:'signal',from:null,to:'YELLOW',at:at-4000},
    {cycle,type:'submit',at:at-1000,text:'private'},
    {cycle,type:'clear',at,level:'YELLOW',by:'private'});
}
history.push({cycle:4,type:'signal',from:null,to:'RED',at:now});
const lamps=['YELLOW','FLASHING_RED','RED'].map(sensorLevel=>({
  sensorTest:true,stationBeacon:true,sensorLevel,sensorVisible:sensorLevel==='RED',
  equipmentId:'TPE-STATION',sensorId:'4-1',sensorCase:{history}
}));
const result=completedBeaconReports(lamps,now);
assert.deepEqual(result.map(r=>r.cycle),[3,2]);
assert.equal(result[0].durationMs,4000);
assert(!JSON.stringify(result).includes('private'));
assert(!keepTask({status:'done',completedAt:cutoff+1},now));
const leap=[{...lamps[0],sensorCase:{history:[{cycle:1,type:'clear',at:Date.parse('2024-02-29T01:00:00+08:00')}]}}];
const expires=Date.parse('2026-02-28T01:00:00+08:00');
assert.equal(completedBeaconReports(leap,expires-1).length,1);
assert.equal(completedBeaconReports(leap,expires).length,0);
console.log('PASS: completed cycles, deduplication, two Taipei calendar years, leap day, privacy and ordinary retention');

history.push({type:'maintenance_closed',cycle:4,level:'MAINTENANCE',from:'RED',at:now+1000,occurredAt:now+900});
history.push({type:'signal',cycle:5,from:null,to:'FLASHING_RED',at:now+1500});
const closed=completedBeaconReports(lamps,now+2000);
assert.equal(closed[0].cycle,4);
assert.equal(closed[0].approvedAt,null);
assert.equal(closed[0].maintenanceAt,now+900);
assert.equal(closed[0].durationMs,1000);
assert.equal(closed[0].timeline.at(-1).type,'maintenance_closed');
assert.equal(closed[0].timeline.at(-1).occurredAt,now+900);
