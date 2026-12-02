import 'dotenv/config';
import express from 'express';
import { timingSafeEqual } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { createClient } from '@supabase/supabase-js';

export async function triggerAutoDispatch(task) {
  // Database initialization atomically persists the supervisor queue at insertion.
  // No in-memory dispatch job can be lost between accepting the event and queuing it.
  if(task.status!=='OPEN'||!task.payload?.externalEventId)throw new Error('Shared emergency queue initialization missing');
  console.info('[auto-dispatch] shared emergency queue ready', { task_id: task.id });
}

function authorized(header, apiKey) {
  if (typeof header !== 'string' || !header.startsWith('Bearer ')) return false;
  const actual = Buffer.from(header.slice(7)),expected = Buffer.from(apiKey);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

export function validateEvent(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return { error:'JSON body must be an object' };
  for (const key of ['event_id','category','occurred_at','location','severity']) {
    if (typeof body[key] !== 'string' || !body[key].trim()) return { error:`${key} is required and must be a non-empty string` };
  }
  if (!['YELLOW','RED'].includes(body.severity)) return { error:'severity must be YELLOW or RED' };
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/.test(body.occurred_at)
    || !Number.isFinite(Date.parse(body.occurred_at))) return { error:'occurred_at must be an ISO 8601 timestamp with timezone' };
  const [year,month,day] = body.occurred_at.slice(0,10).split('-').map(Number);
  const check = new Date(Date.UTC(year,month-1,day));
  if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month-1 || check.getUTCDate() !== day) return { error:'occurred_at contains an invalid date' };
  const description = body.description ?? '';
  if (typeof description !== 'string') return { error:'description must be a string' };
  const images = body.images ?? [];
  if (!Array.isArray(images) || images.some(value => {
    if (typeof value !== 'string') return true;
    try { const url=new URL(value); return !['http:','https:'].includes(url.protocol)||!!url.username||!!url.password; } catch { return true; }
  })) return { error:'images must be an array of HTTP or HTTPS image URLs' };
  return { task:{external_event_id:body.event_id.trim(),category:body.category.trim(),
    occurred_at:body.occurred_at,location:body.location.trim(),severity:body.severity,description,images,status:'DISPATCHING'} };
}

export function createApp({supabase,apiKey,dispatch=triggerAutoDispatch,logger=console}) {
  if (!apiKey) throw new Error('PARTNER_API_KEY is required');
  const app=express();
  app.disable('x-powered-by');
  app.get('/health',(_req,res)=>res.status(200).json({status:'ok'}));
  app.post('/v1/emergency-tasks',(req,res,next)=>{
    if (!authorized(req.get('Authorization'),apiKey)) return res.status(401).json({error:'unauthorized'});
    next();
  },express.json({limit:'1mb',strict:true}),async(req,res)=>{
    const validated=validateEvent(req.body);
    if (validated.error) return res.status(400).json({error:'invalid_request',message:validated.error});
    try {
      const {data,error}=await supabase.from('emergency_tasks').insert(validated.task).select('*').single();
      if (error?.code==='23505') return res.status(409).json({error:'duplicate_event',message:'event_id already exists'});
      if (error||!data?.id) {
        logger.error('[emergency-intake] insert failed',{code:error?.code||'missing_result'});
        return res.status(500).json({error:'storage_error'});
      }
      res.status(201).json({task_id:data.id});
      setImmediate(()=>{Promise.resolve().then(()=>dispatch(data)).catch(()=>logger.error('[auto-dispatch] hook failed',{task_id:data.id}));});
    } catch {
      logger.error('[emergency-intake] storage unavailable');
      res.status(500).json({error:'storage_error'});
    }
  });
  app.use((error,_req,res,_next)=>{
    if(error.type==='entity.too.large')return res.status(413).json({error:'payload_too_large'});
    if(error.type==='entity.parse.failed'||error instanceof SyntaxError)return res.status(400).json({error:'invalid_json'});
    logger.error('[emergency-intake] unexpected request error');
    res.status(500).json({error:'internal_error'});
  });
  return app;
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  for(const name of ['SUPABASE_URL','SUPABASE_SERVICE_ROLE_KEY','PARTNER_API_KEY']){
    if(!process.env[name])throw new Error(`Missing environment variable: ${name}`);
  }
  const supabase=createClient(process.env.SUPABASE_URL,process.env.SUPABASE_SERVICE_ROLE_KEY,
    {auth:{persistSession:false,autoRefreshToken:false},global:{fetch:(url,options)=>fetch(url,{...options,signal:options?.signal||AbortSignal.timeout(15000)})}});
  const server=createApp({supabase,apiKey:process.env.PARTNER_API_KEY}).listen(Number(process.env.PORT||3001),'0.0.0.0',()=>console.info('[emergency-intake] listening'));
  const stop=()=>{server.close(()=>process.exit(0));setTimeout(()=>process.exit(1),10000).unref();};
  process.on('SIGTERM',stop);process.on('SIGINT',stop);
}
