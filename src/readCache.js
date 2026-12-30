// Database revisions are advanced by transactional triggers, including writes
// from another API instance or direct SQL. No task bodies are polled unchanged.
// Source strings are durable revision keys shared with existing log cursors.
const streams={
  work_orders:['t.id,t.maintenance_payload AS payload,t.maintenance_updated_at AS updated_at','maintenance'],
  repair_tasks:['t.id,t.payload,t.revision,t.updated_at','repair'],
  emergency_tasks:['t.id,t.payload,t.revision,t.updated_at,t.status','emergency'],
  task_work_times:['t.*',null]
};
export async function readChanges(conn,source,after=0){
  if(!Object.hasOwn(streams,source))throw Error('Unknown cache source');
  const [head]=await conn.query('SELECT version FROM public.read_revisions WHERE source=$1',[source]);
  if(!head)throw Error('Read-cache schema is not initialized');
  const version=Number(head.version);
  // A restored database may have an older revision than a local checkpoint.
  const cursor=after>version?0:after;
  if(version===cursor)return {version,changes:[]};
  const [fields,kind]=streams[source];
  const join=kind?'public.mechanical_work_orders t ON t.kind=$3 AND t.id=c.record_id':'public.task_work_times t ON t.id::text=c.record_id';
  const changes=await conn.query(`SELECT c.record_id,c.version AS change_version,c.deleted,${fields}
    FROM public.read_changes c LEFT JOIN ${join}
    WHERE c.source=$1 AND c.version>$2 ORDER BY c.version,c.record_id`,kind?[source,cursor,kind]:[source,cursor]);
  // Advance to the version read BEFORE the delta query. Concurrent newer rows
  // may be reread once, but can never be skipped due to commit ordering.
  return {version,changes};
}
export function createReadCache(){
  const tables=new Map(),values=new Map();
  return {
    async rows(conn,source){
      let entry=tables.get(source);
      if(!entry){entry={version:0,rows:new Map(),pending:null};tables.set(source,entry);}
      if(!entry.pending)entry.pending=(async()=>{
        const delta=await readChanges(conn,source,entry.version);
        if(delta.version<entry.version)entry.rows.clear();
        for(const change of delta.changes){
          if(change.deleted||change.id==null)entry.rows.delete(change.record_id);
          else{const {record_id,change_version,deleted,...row}=change;entry.rows.set(record_id,row);}
        }
        entry.version=delta.version;
      })().finally(()=>{entry.pending=null;});
      await entry.pending;
      return structuredClone([...entry.rows.values()]);
    },
    async value(conn,key,sources,load){
      const revisions=await conn.query('SELECT source,version FROM public.read_revisions WHERE source=ANY($1::text[]) ORDER BY source',[sources]);
      if(revisions.length!==sources.length)throw Error('Read-cache catalog schema is not initialized');
      const version=JSON.stringify(revisions);
      let entry=values.get(key);
      if(!entry||entry.version!==version){
        entry={version,promise:Promise.resolve().then(load)};values.set(key,entry);
        entry.promise.catch(()=>{if(values.get(key)===entry)values.delete(key);});
      }
      return structuredClone(await entry.promise);
    },
  };
}
export const readCache=createReadCache();
